begin;

-- Per-tenancy payment rules: refuse online payments, refuse partial payments.
--
-- In much of the US, accepting part of the rent after serving a pay-or-quit notice can waive the
-- right to proceed, and a landlord who has had payments bounce often requires certified funds. Both
-- need the app to stop taking money it should not take, for one household, without touching anyone
-- else's.
--
-- Enforcement sits on the one table every new payment passes through. A resident checkout
-- (prepare_resident_payment_session, provider payment in status 'created') and a payment staff record
-- by hand (record_manual_payment, a manual source) are both refused. Provider cash that Stripe has
-- already moved is confirmed by updating its existing payment, never by inserting one, so a webhook
-- can never be refused for money that already arrived.
--
-- "Partial" means less than everything due today in the property's time zone, net of amounts an
-- online checkout already in flight has reserved. Charges due later do not count.

alter table public.tenancies
  add column if not exists online_payments_allowed boolean not null default true,
  add column if not exists partial_payments_allowed boolean not null default true,
  add column if not exists payment_rules_updated_at timestamptz,
  add column if not exists payment_rules_updated_by uuid references auth.users(id) on delete restrict;

create function private.tenancy_due_now_minor(p_organization_id uuid,p_tenancy_id uuid)
returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum(greatest(c.amount_minor
      -coalesce((select sum(a.amount_minor) from public.payment_allocations a
        where a.organization_id=c.organization_id and a.charge_id=c.id and a.reversed_at is null),0)
      -private.reserved_rent_minor(c.organization_id,c.id),0)),0)::bigint
  from public.charges c
  join public.tenancies t on t.organization_id=c.organization_id and t.id=c.tenancy_id
  join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
  where c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id
    and c.status in ('open','partially_paid') and c.due_date<=(now() at time zone p.time_zone)::date
$$;
revoke all on function private.tenancy_due_now_minor(uuid,uuid) from public,anon,authenticated,service_role;

create function private.enforce_tenancy_payment_rules()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_tenancy public.tenancies%rowtype;
  v_due_minor bigint;
begin
  select t.* into v_tenancy from public.tenancies t where t.organization_id=new.organization_id and t.id=new.tenancy_id;
  if not found then return new; end if;
  if new.payment_source='provider' and not v_tenancy.online_payments_allowed then
    raise exception using errcode='23514',message='ONLINE_PAYMENTS_DISABLED';
  end if;
  if not v_tenancy.partial_payments_allowed then
    v_due_minor := private.tenancy_due_now_minor(new.organization_id,new.tenancy_id);
    if v_due_minor>0 and new.amount_minor<v_due_minor then
      raise exception using errcode='23514',message='PARTIAL_PAYMENT_NOT_ACCEPTED',detail=v_due_minor::text;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_tenancy_payment_rules() from public,anon,authenticated,service_role;

create trigger enforce_tenancy_payment_rules before insert on public.payments
  for each row when (new.payment_source<>'provider' or new.status='created')
  execute function private.enforce_tenancy_payment_rules();

create function public.set_tenancy_payment_rules(
  p_organization_id uuid,
  p_tenancy_id uuid,
  p_online_payments_allowed boolean,
  p_partial_payments_allowed boolean,
  p_reason text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_tenancy public.tenancies%rowtype;
  v_reason text := nullif(regexp_replace(trim(coalesce(p_reason,'')),'\s+',' ','g'),'');
  v_changed boolean;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_online_payments_allowed is null or p_partial_payments_allowed is null then
    raise exception using errcode='22023',message='INVALID_PAYMENT_RULES';
  end if;
  if v_reason is null or length(v_reason) not between 3 and 500 then
    raise exception using errcode='23514',message='INVALID_PAYMENT_RULES_REASON';
  end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'tenancyId',p_tenancy_id,'onlinePaymentsAllowed',p_online_payments_allowed,
    'partialPaymentsAllowed',p_partial_payments_allowed,'reason',v_reason
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetTenancyPaymentRules' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id and t.organization_id=p_organization_id for update;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'SetTenancyPaymentRules',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  v_changed := v_tenancy.online_payments_allowed is distinct from p_online_payments_allowed
    or v_tenancy.partial_payments_allowed is distinct from p_partial_payments_allowed;
  if v_changed then
    update public.tenancies set online_payments_allowed=p_online_payments_allowed,partial_payments_allowed=p_partial_payments_allowed,
      payment_rules_updated_at=now(),payment_rules_updated_by=v_actor_id,updated_at=now()
    where id=v_tenancy.id;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,before_data,after_data)
    values (p_organization_id,v_actor_id,'user','tenancy.payment_rules_changed','tenancy',v_tenancy.id,v_correlation_id,v_reason,
      jsonb_build_object('onlinePaymentsAllowed',v_tenancy.online_payments_allowed,'partialPaymentsAllowed',v_tenancy.partial_payments_allowed),
      jsonb_build_object('onlinePaymentsAllowed',p_online_payments_allowed,'partialPaymentsAllowed',p_partial_payments_allowed));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'tenancy.payment_rules_changed','tenancy',v_tenancy.id,v_correlation_id,jsonb_build_object(
      'tenancyId',v_tenancy.id,'onlinePaymentsAllowed',p_online_payments_allowed,'partialPaymentsAllowed',p_partial_payments_allowed));
  end if;

  v_response := jsonb_build_object('tenancyId',v_tenancy.id,'onlinePaymentsAllowed',p_online_payments_allowed,
    'partialPaymentsAllowed',p_partial_payments_allowed,'changed',v_changed);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='tenancy',resource_id=v_tenancy.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetTenancyPaymentRules' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.set_tenancy_payment_rules(uuid,uuid,boolean,boolean,text,text) from public,anon;
grant execute on function public.set_tenancy_payment_rules(uuid,uuid,boolean,boolean,text,text) to authenticated;

-- The rules for one tenancy, for its residents (to shape checkout) and its staff (to change them).
-- Null when the caller can see neither.
create function public.get_tenancy_payment_rules(p_tenancy_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tenancy public.tenancies%rowtype;
  v_staff boolean;
  v_can_manage boolean;
begin
  if auth.uid() is null then return null; end if;
  select t.* into v_tenancy from public.tenancies t where t.id=p_tenancy_id;
  if not found then return null; end if;
  v_can_manage := private.has_property_access(v_tenancy.property_id,'finance.manage');
  v_staff := v_can_manage or private.has_property_access(v_tenancy.property_id,'finance.read');
  if not v_staff and not private.can_access_tenancy_finances(v_tenancy.id,auth.uid()) then return null; end if;
  return jsonb_build_object(
    'tenancyId',v_tenancy.id,'onlinePaymentsAllowed',v_tenancy.online_payments_allowed,
    'partialPaymentsAllowed',v_tenancy.partial_payments_allowed,
    'dueNowMinor',private.tenancy_due_now_minor(v_tenancy.organization_id,v_tenancy.id),
    'canManage',v_can_manage,
    'updatedAt',case when v_staff then v_tenancy.payment_rules_updated_at end
  );
end;
$$;
revoke all on function public.get_tenancy_payment_rules(uuid) from public,anon,service_role;
grant execute on function public.get_tenancy_payment_rules(uuid) to authenticated;

commit;
