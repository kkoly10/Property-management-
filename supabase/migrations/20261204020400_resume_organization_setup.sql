begin;

create table private.organization_setup_drafts (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid not null references auth.users(id) on delete cascade,
  start_path text not null check (start_path in ('property_manager','self_managing')),
  signup_intent_id uuid references private.signup_pricing_intents(id) on delete cascade,
  schema_version integer not null default 1 check (schema_version=1),
  revision integer not null default 1 check (revision>0),
  fields jsonb not null default '{}'::jsonb check (jsonb_typeof(fields)='object'),
  operation_key uuid not null,
  expires_at timestamptz not null default (now() + interval '7 days'),
  request_hash text,
  organization_receipt jsonb,
  unique (actor_user_id,operation_key),
  check (
    (organization_receipt is null and request_hash is null)
    or (organization_receipt is not null and request_hash is not null and fields='{}'::jsonb)
  )
);
create unique index organization_setup_one_pending
  on private.organization_setup_drafts(actor_user_id,start_path,signup_intent_id) nulls not distinct
  where organization_receipt is null;
alter table private.organization_setup_drafts enable row level security;
revoke all on private.organization_setup_drafts from public,anon,authenticated,service_role;

create function private.require_organization_setup_actor(p_actor uuid,p_start_path text,p_signup_intent uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_start_path is null or p_start_path not in ('property_manager','self_managing')
     or not exists(select 1 from auth.users u where u.id=p_actor and u.email_confirmed_at is not null) then
    raise exception using errcode='42501',message='ORGANIZATION_SETUP_UNAVAILABLE';
  end if;
  if p_signup_intent is not null and not exists (
    select 1 from private.signup_pricing_intents i
    where i.id=p_signup_intent and i.actor_user_id=p_actor and i.expires_at>now() and i.customer_path=p_start_path
  ) then
    raise exception using errcode='42501',message='SIGNUP_INTENT_UNAVAILABLE';
  end if;
end;
$$;
revoke all on function private.require_organization_setup_actor(uuid,text,uuid) from public,anon,authenticated,service_role;

create function public.get_organization_setup_draft(p_start_path text,p_signup_intent uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_draft private.organization_setup_drafts%rowtype;
begin
  perform private.require_organization_setup_actor(v_actor,p_start_path,p_signup_intent);
  select d.* into v_draft from private.organization_setup_drafts d
  where d.actor_user_id=v_actor and d.start_path=p_start_path and d.signup_intent_id is not distinct from p_signup_intent
    and d.organization_receipt is null and d.expires_at>now();
  return jsonb_build_object('revision',coalesce(v_draft.revision,0),'fields',coalesce(v_draft.fields,'{}'::jsonb),
    'operationKey',v_draft.operation_key);
end;
$$;
revoke all on function public.get_organization_setup_draft(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_organization_setup_draft(text,uuid) to authenticated;

create function public.save_organization_setup_draft(
  p_start_path text,p_signup_intent uuid,p_expected_revision integer,p_operation_key uuid,p_fields jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_draft private.organization_setup_drafts%rowtype;
begin
  perform private.require_organization_setup_actor(v_actor,p_start_path,p_signup_intent);
  if p_expected_revision is null or p_expected_revision<0 or p_operation_key is null
     or (p_signup_intent is not null and p_signup_intent<>p_operation_key)
     or coalesce(jsonb_typeof(p_fields),'null')<>'object' or octet_length(p_fields::text)>1600 then
    raise exception using errcode='22023',message='INVALID_ORGANIZATION_SETUP_DRAFT';
  end if;
  if exists (
    select 1 from jsonb_each(p_fields) f
    where jsonb_typeof(f.value)<>'string' or case f.key
      when 'displayName' then length(f.value #>> '{}')>160
      when 'slug' then length(f.value #>> '{}')>81
      when 'customerPath' then (f.value #>> '{}') not in ('property_manager','self_managing')
      when 'headquartersCountryCode' then (f.value #>> '{}') not in ('US','CA','MX')
      when 'defaultLocale' then (f.value #>> '{}') not in ('en-US','en-CA','fr-CA','es-MX')
      when 'defaultTimeZone' then not exists (select 1 from pg_catalog.pg_timezone_names tz where tz.name=f.value #>> '{}')
      else true
    end
  ) then raise exception using errcode='22023',message='INVALID_ORGANIZATION_SETUP_DRAFT'; end if;

  perform pg_advisory_xact_lock(hashtextextended('organization-setup:'||v_actor::text||':'||p_start_path||':'||coalesce(p_signup_intent::text,''),0));
  delete from private.organization_setup_drafts d where d.actor_user_id=v_actor and d.start_path=p_start_path
    and d.signup_intent_id is not distinct from p_signup_intent and d.expires_at<=now() and d.organization_receipt is null;
  select d.* into v_draft from private.organization_setup_drafts d
  where d.actor_user_id=v_actor and d.start_path=p_start_path and d.signup_intent_id is not distinct from p_signup_intent
    and d.organization_receipt is null for update;

  if p_expected_revision<>coalesce(v_draft.revision,0) or (v_draft.operation_key is not null and v_draft.operation_key<>p_operation_key) then
    raise exception using errcode='40001',message='ORGANIZATION_SETUP_CHANGED';
  end if;
  if v_draft.id is null then
    insert into private.organization_setup_drafts(actor_user_id,start_path,signup_intent_id,operation_key,fields)
    values (v_actor,p_start_path,p_signup_intent,p_operation_key,p_fields);
  else
    update private.organization_setup_drafts set revision=revision+1,fields=p_fields,expires_at=now()+interval '7 days' where id=v_draft.id;
  end if;
  return jsonb_build_object('revision',p_expected_revision+1);
end;
$$;
revoke all on function public.save_organization_setup_draft(text,uuid,integer,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.save_organization_setup_draft(text,uuid,integer,uuid,jsonb) to authenticated;

create function public.complete_organization_setup_draft(
  p_actor_user_id uuid,p_start_path text,p_signup_intent uuid,p_expected_revision integer,p_operation_key uuid,
  p_display_name text,p_slug text,p_customer_path text,p_headquarters_country_code char(2),p_default_locale text,
  p_default_time_zone text,p_terms_version text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_draft private.organization_setup_drafts%rowtype;
  v_receipt jsonb;
  v_hash text;
begin
  perform private.require_organization_setup_actor(p_actor_user_id,p_start_path,null);
  if p_expected_revision is null or p_expected_revision<0 or p_operation_key is null
     or (p_signup_intent is not null and p_signup_intent<>p_operation_key) then
    raise exception using errcode='22023',message='INVALID_ORGANIZATION_SETUP_DRAFT';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('organization-setup:'||p_actor_user_id::text||':'||p_start_path||':'||coalesce(p_signup_intent::text,''),0));
  v_hash := encode(sha256(convert_to(jsonb_build_array(p_start_path,p_signup_intent,p_display_name,p_slug,p_customer_path,
    p_headquarters_country_code,p_default_locale,p_default_time_zone,p_terms_version)::text,'UTF8')),'hex');
  select d.* into v_draft from private.organization_setup_drafts d where d.actor_user_id=p_actor_user_id
    and d.operation_key=p_operation_key and d.organization_receipt is not null;
  if found then
    if v_draft.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    return v_draft.organization_receipt;
  end if;

  perform private.require_organization_setup_actor(p_actor_user_id,p_start_path,p_signup_intent);
  delete from private.organization_setup_drafts d where d.actor_user_id=p_actor_user_id and d.start_path=p_start_path
    and d.signup_intent_id is not distinct from p_signup_intent and d.expires_at<=now() and d.organization_receipt is null;
  select d.* into v_draft from private.organization_setup_drafts d
  where d.actor_user_id=p_actor_user_id and d.start_path=p_start_path and d.signup_intent_id is not distinct from p_signup_intent
    and d.organization_receipt is null for update;
  if p_expected_revision<>coalesce(v_draft.revision,0) or (v_draft.operation_key is not null and v_draft.operation_key<>p_operation_key) then
    raise exception using errcode='40001',message='ORGANIZATION_SETUP_CHANGED';
  end if;
  if p_signup_intent is null then
    v_receipt := public.create_organization_as_actor(p_actor_user_id,p_display_name,p_slug,p_customer_path,p_headquarters_country_code,
      p_default_locale,p_default_time_zone,p_terms_version,p_operation_key::text);
  else
    v_receipt := public.create_organization_from_signup_intent(p_signup_intent,p_actor_user_id,p_display_name,p_slug,p_customer_path,
      p_headquarters_country_code,p_default_locale,p_default_time_zone,p_terms_version,p_operation_key::text);
  end if;
  if v_draft.id is null then
    insert into private.organization_setup_drafts(actor_user_id,start_path,signup_intent_id,operation_key,request_hash,organization_receipt)
    values (p_actor_user_id,p_start_path,p_signup_intent,p_operation_key,v_hash,v_receipt);
  else
    update private.organization_setup_drafts set revision=revision+1,fields='{}'::jsonb,request_hash=v_hash,organization_receipt=v_receipt where id=v_draft.id;
  end if;
  return v_receipt;
end;
$$;
revoke all on function public.complete_organization_setup_draft(uuid,text,uuid,integer,uuid,text,text,text,char,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.complete_organization_setup_draft(uuid,text,uuid,integer,uuid,text,text,text,char,text,text,text) to service_role;

commit;
