begin;

create table private.signup_pricing_intents (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid not null references auth.users(id) on delete cascade,
  customer_path text not null check (customer_path in ('self_managing','property_manager')),
  intended_plan text not null check (intended_plan in ('free','starter','growth','pro')),
  price_book text not null check (price_book in ('US','CA','MX')),
  billing_period text not null check (billing_period in ('monthly','annual')),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  organization_id uuid unique references public.organizations(id) on delete cascade,
  operation_key text,
  check ((organization_id is null) = (operation_key is null))
);
create index signup_pricing_intents_expiry_idx on private.signup_pricing_intents(expires_at);
alter table private.signup_pricing_intents enable row level security;
revoke all on private.signup_pricing_intents from public,anon,authenticated,service_role;

create function public.create_signup_pricing_intent(
  p_actor_user_id uuid, p_customer_path text, p_plan text, p_price_book text, p_billing_period text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_intent_id uuid;
begin
  delete from private.signup_pricing_intents
  where id in (
    select i.id from private.signup_pricing_intents i
    where i.expires_at <= now() and i.organization_id is null
    order by i.expires_at
    limit 100 for update skip locked
  );

  insert into private.signup_pricing_intents(actor_user_id,customer_path,intended_plan,price_book,billing_period)
  values (p_actor_user_id,p_customer_path,p_plan,p_price_book,p_billing_period)
  returning id into v_intent_id;

  return v_intent_id;
end;
$$;
revoke all on function public.create_signup_pricing_intent(uuid,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.create_signup_pricing_intent(uuid,text,text,text,text) to service_role;

create function public.get_signup_pricing_intent(p_intent_id uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'customerPath', i.customer_path, 'plan', i.intended_plan, 'country', i.price_book, 'period', i.billing_period,
    'organizationId', i.organization_id
  )
  from private.signup_pricing_intents i
  join auth.users u on u.id=i.actor_user_id and u.email_confirmed_at is not null
  where i.id=p_intent_id and i.actor_user_id=(select auth.uid())
    and (
      (i.organization_id is null and i.expires_at>now())
      or private.has_active_organization_membership(i.organization_id)
    )
$$;
revoke all on function public.get_signup_pricing_intent(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_signup_pricing_intent(uuid) to authenticated;

create function public.create_organization_from_signup_intent(
  p_intent_id uuid,
  p_actor_user_id uuid,
  p_display_name text,
  p_slug text,
  p_customer_path text,
  p_headquarters_country_code char(2),
  p_default_locale text,
  p_default_time_zone text,
  p_terms_version text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_intent private.signup_pricing_intents%rowtype;
  v_receipt jsonb;
  v_org_id uuid;
begin
  select i.* into v_intent
  from private.signup_pricing_intents i
  join auth.users u on u.id=i.actor_user_id and u.email_confirmed_at is not null
  where i.id=p_intent_id and i.actor_user_id=p_actor_user_id
  for update of i;

  if not found or (v_intent.organization_id is null and v_intent.expires_at<=now())
     or (v_intent.organization_id is not null and v_intent.operation_key<>p_idempotency_key) then
    raise exception using errcode='42501',message='SIGNUP_INTENT_UNAVAILABLE';
  end if;

  v_receipt := public.create_organization_as_actor(
    p_actor_user_id,p_display_name,p_slug,p_customer_path,p_headquarters_country_code,p_default_locale,
    p_default_time_zone,p_terms_version,p_idempotency_key
  );
  v_org_id := (v_receipt->>'organizationId')::uuid;

  if v_intent.organization_id is not null and v_intent.organization_id<>v_org_id then
    raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
  end if;

  update private.signup_pricing_intents
  set organization_id=v_org_id,operation_key=p_idempotency_key
  where id=p_intent_id;

  return v_receipt;
end;
$$;
revoke all on function public.create_organization_from_signup_intent(uuid,uuid,text,text,text,char,text,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.create_organization_from_signup_intent(uuid,uuid,text,text,text,char,text,text,text,text)
  to service_role;

create function public.get_workspace_setup_pricing(p_organization_id uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('plan', i.intended_plan,'country', i.price_book,'period', i.billing_period)
  from private.signup_pricing_intents i
  where i.organization_id=p_organization_id and private.has_unscoped_org_permission(p_organization_id,'organization.manage')
$$;
revoke all on function public.get_workspace_setup_pricing(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_setup_pricing(uuid) to authenticated;

commit;
