begin;

create table private.inventory_setup_drafts (
  actor_user_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  form_kind text not null check (form_kind in ('property','rental')),
  operation_key uuid not null,
  schema_version integer not null default 1 check (schema_version=1),
  revision integer not null default 1 check (revision>0),
  fields jsonb not null default '{}'::jsonb check (jsonb_typeof(fields)='object'),
  expires_at timestamptz not null default (now()+interval '7 days'),
  request_hash text,
  receipt jsonb,
  primary key (actor_user_id,organization_id,form_kind,operation_key),
  check ((receipt is null and request_hash is null) or (receipt is not null and request_hash is not null and fields='{}'::jsonb))
);
create unique index inventory_setup_one_pending
  on private.inventory_setup_drafts(actor_user_id,organization_id,form_kind) where receipt is null;
alter table private.inventory_setup_drafts enable row level security;
revoke all on private.inventory_setup_drafts from public,anon,authenticated,service_role;

create function private.require_inventory_setup(p_organization_id uuid,p_kind text) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_kind='property' and (
    private.has_org_permission(p_organization_id,'organization.manage')
    or private.has_unscoped_org_permission(p_organization_id,'property.manage')
  ) then return; end if;
  if p_kind='rental' and private.has_unscoped_org_permission(p_organization_id,'property.manage') and exists (
    select 1 from public.organizations o where o.id=p_organization_id and o.customer_path='self_managing'
  ) then return; end if;
  raise exception using errcode='42501',message='INVENTORY_SETUP_UNAVAILABLE';
end;
$$;
revoke all on function private.require_inventory_setup(uuid,text) from public,anon,authenticated,service_role;

create function private.lock_inventory_setup(p_organization_id uuid,p_kind text)
returns private.inventory_setup_drafts
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_draft private.inventory_setup_drafts%rowtype;
begin
  perform private.require_inventory_setup(p_organization_id,p_kind);
  perform pg_advisory_xact_lock(hashtextextended('inventory-setup:'||v_actor::text||':'||p_organization_id::text||':'||p_kind,0));
  perform private.require_inventory_setup(p_organization_id,p_kind);
  delete from private.inventory_setup_drafts d where d.actor_user_id=v_actor and d.organization_id=p_organization_id
    and d.form_kind=p_kind and d.expires_at<=now() and d.receipt is null;
  select d.* into v_draft from private.inventory_setup_drafts d where d.actor_user_id=v_actor and d.organization_id=p_organization_id
    and d.form_kind=p_kind and d.receipt is null for update;
  return v_draft;
end;
$$;
revoke all on function private.lock_inventory_setup(uuid,text) from public,anon,authenticated,service_role;

create function public.get_inventory_setup_draft(p_organization_id uuid,p_kind text) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_draft private.inventory_setup_drafts%rowtype;
begin
  perform private.require_inventory_setup(p_organization_id,p_kind);
  select d.* into v_draft from private.inventory_setup_drafts d where d.actor_user_id=(select auth.uid()) and d.organization_id=p_organization_id
    and d.form_kind=p_kind and d.receipt is null and d.expires_at>now();
  return jsonb_build_object('revision',coalesce(v_draft.revision,0),'fields',coalesce(v_draft.fields,'{}'::jsonb),'operationKey',v_draft.operation_key);
end;
$$;
revoke all on function public.get_inventory_setup_draft(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.get_inventory_setup_draft(uuid,text) to authenticated;

create function public.save_inventory_setup_draft(
  p_organization_id uuid,p_kind text,p_expected_revision integer,p_operation_key uuid,p_fields jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_draft private.inventory_setup_drafts%rowtype;
  v_book text;
  v_property text;
begin
  perform private.require_inventory_setup(p_organization_id,p_kind);
  if p_expected_revision is null or p_expected_revision<0 or p_operation_key is null
     or coalesce(jsonb_typeof(p_fields),'null')<>'object' or octet_length(p_fields::text)>6500 then
    raise exception using errcode='22023',message='INVALID_INVENTORY_SETUP_DRAFT';
  end if;
  if exists (
    select 1 from jsonb_each(p_fields) f
    where jsonb_typeof(f.value)<>'string' or length(f.value #>> '{}')>case
      when f.key in ('addressLine1','addressLine2') then 200
      when f.key='locality' then 120
      when f.key='subdivisionCode' then 100
      when f.key='postalCode' then 30
      when f.key='countryCode' then 2
      when f.key='timeZone' then 80
      when p_kind='property' and f.key='accountingBookId' then 36
      when p_kind='property' and f.key='name' then 160
      when p_kind='property' and f.key='propertyType' then 32
      when p_kind='rental' and f.key in ('propertyId','bookId') then 36
      when p_kind='rental' and f.key='legalName' then 200
      when p_kind='rental' and f.key='propertyName' then 160
      when p_kind='rental' and f.key='spaceName' then 80
      when p_kind='rental' and f.key in ('spaceType','entityType','firstAction') then 20
      when p_kind='rental' and f.key in ('bedrooms','bathrooms','entrance','kitchen','bathroom','laundry') then 8
      when p_kind='rental' and f.key in ('utilitiesNotes','parkingNotes') then 500
      else -1
    end
  ) then raise exception using errcode='22023',message='INVALID_INVENTORY_SETUP_DRAFT'; end if;

  v_draft := private.lock_inventory_setup(p_organization_id,p_kind);
  if p_expected_revision<>coalesce(v_draft.revision,0) or (v_draft.operation_key is not null and v_draft.operation_key<>p_operation_key) then
    raise exception using errcode='40001',message='INVENTORY_SETUP_CHANGED';
  end if;
  v_book := nullif(coalesce(p_fields->>'accountingBookId',p_fields->>'bookId'),'');
  v_property := nullif(p_fields->>'propertyId','');
  if v_book is not null and not exists (
    select 1 from public.accounting_books b where b.organization_id=p_organization_id and b.id::text=v_book and b.status='open'
  ) then raise exception using errcode='42501',message='INVENTORY_SETUP_BOOK_UNAVAILABLE'; end if;
  if v_property is not null and not exists (
    select 1 from public.properties p where p.organization_id=p_organization_id and p.id::text=v_property and p.archived_at is null
  ) then raise exception using errcode='42501',message='INVENTORY_SETUP_PROPERTY_UNAVAILABLE'; end if;
  if exists (
    select 1 from private.inventory_setup_drafts d where d.actor_user_id=(select auth.uid()) and d.organization_id=p_organization_id
      and d.form_kind=p_kind and d.operation_key=p_operation_key and d.receipt is not null
  ) then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;

  insert into private.inventory_setup_drafts(actor_user_id,organization_id,form_kind,operation_key,revision,fields)
  values (auth.uid(),p_organization_id,p_kind,p_operation_key,p_expected_revision+1,p_fields)
  on conflict (actor_user_id,organization_id,form_kind,operation_key) do update set
    revision=excluded.revision,fields=excluded.fields,expires_at=now()+interval '7 days';
  return jsonb_build_object('revision',p_expected_revision+1);
end;
$$;
revoke all on function public.save_inventory_setup_draft(uuid,text,integer,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.save_inventory_setup_draft(uuid,text,integer,uuid,jsonb) to authenticated;

create function public.complete_inventory_setup(
  p_organization_id uuid,p_kind text,p_expected_revision integer,p_operation_key uuid,p_details jsonb,p_first_action text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_draft private.inventory_setup_drafts%rowtype;
  v_previous private.inventory_setup_drafts%rowtype;
  v_book public.accounting_books%rowtype;
  v_country text;
  v_receipt jsonb;
  v_hash text;
begin
  if p_expected_revision is null or p_expected_revision<0 or p_operation_key is null
     or coalesce(jsonb_typeof(p_details),'null')<>'object' or octet_length(p_details::text)>8192
     or (p_first_action is not null and (p_kind<>'rental' or p_first_action not in ('existing_renter','find_renter'))) then
    raise exception using errcode='22023',message='INVALID_INVENTORY_SETUP_DRAFT';
  end if;
  v_draft := private.lock_inventory_setup(p_organization_id,p_kind);
  v_hash := encode(sha256(convert_to(jsonb_build_array(p_details,p_first_action)::text,'UTF8')),'hex');
  select d.* into v_previous from private.inventory_setup_drafts d where d.actor_user_id=(select auth.uid())
    and d.organization_id=p_organization_id and d.form_kind=p_kind and d.operation_key=p_operation_key and d.receipt is not null;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    return v_previous.receipt;
  end if;
  if p_expected_revision<>coalesce(v_draft.revision,0) or (v_draft.operation_key is not null and v_draft.operation_key<>p_operation_key) then
    raise exception using errcode='40001',message='INVENTORY_SETUP_CHANGED';
  end if;

  if p_kind='property' then
    v_country := p_details->>'countryCode';
    if v_country is null or v_country not in ('US','CA','MX') or not exists (
      select 1 from pg_catalog.pg_timezone_names tz where tz.name=p_details->>'timeZone'
    ) then raise exception using errcode='22023',message='INVALID_PROPERTY_LOCATION'; end if;
    select b.* into v_book from public.accounting_books b where b.organization_id=p_organization_id and b.status='open'
      and b.id=(p_details->>'accountingBookId')::uuid;
    if not found then raise exception using errcode='42501',message='INVENTORY_SETUP_BOOK_UNAVAILABLE'; end if;
    v_receipt := public.create_property(p_organization_id,v_book.operating_entity_id,v_book.id,v_country||'_NATIONAL',
      p_details->>'name',p_details->>'propertyType',p_details->>'addressLine1',p_details->>'addressLine2',p_details->>'locality',
      p_details->>'subdivisionCode',p_details->>'postalCode',v_country::char(2),p_details->>'timeZone',p_operation_key::text);
  else
    v_receipt := public.create_homeowner_rental(p_organization_id,p_details,p_operation_key::text);
    if p_first_action is not null then
      v_receipt := v_receipt || jsonb_build_object('firstAction',p_first_action);
    end if;
  end if;

  insert into private.inventory_setup_drafts(actor_user_id,organization_id,form_kind,operation_key,revision,request_hash,receipt)
  values (auth.uid(),p_organization_id,p_kind,p_operation_key,p_expected_revision+1,v_hash,v_receipt)
  on conflict (actor_user_id,organization_id,form_kind,operation_key) do update set
    revision=excluded.revision,fields='{}'::jsonb,request_hash=excluded.request_hash,receipt=excluded.receipt;
  return v_receipt;
end;
$$;
revoke all on function public.complete_inventory_setup(uuid,text,integer,uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.complete_inventory_setup(uuid,text,integer,uuid,jsonb,text) to authenticated;

create function public.get_rental_setup_first_action(p_organization_id uuid,p_unit_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select d.receipt->>'firstAction' from private.inventory_setup_drafts d
  where d.actor_user_id=(select auth.uid()) and d.organization_id=p_organization_id and d.form_kind='rental'
    and d.receipt->>'unitId'=p_unit_id::text and private.has_unscoped_org_permission(p_organization_id,'property.manage')
    and not exists (
      select 1 from public.tenancies t where t.organization_id=p_organization_id and t.unit_id=p_unit_id
    )
    and not exists (
      select 1 from public.rental_listings l where l.organization_id=p_organization_id and l.unit_id=p_unit_id
        and l.published_at is not null and d.receipt->>'firstAction'='find_renter'
    )
$$;
revoke all on function public.get_rental_setup_first_action(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_rental_setup_first_action(uuid,uuid) to authenticated;

commit;
