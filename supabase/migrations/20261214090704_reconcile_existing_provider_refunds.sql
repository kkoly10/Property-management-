begin;

create function private.provider_refund_reconciliation_binding(
  p_organization_id uuid,p_payment_id uuid,p_operating_entity_id uuid
)
returns table(provider_account_id text,provider_charge_id text)
language plpgsql stable set search_path='' as $$
declare
  v_bindings bigint;
begin
  -- Multiple attempts can name the same provider object. A conflicting or incomplete successful binding must not be guessed.
  select count(*),min(binding.account_id),min(binding.charge_id) into v_bindings,provider_account_id,provider_charge_id
  from (
    select distinct a.provider_connection_id,c.provider_account_id as account_id,a.provider_charge_id as charge_id
    from public.payment_attempts a
    left join public.provider_connections c on c.organization_id=a.organization_id and c.id=a.provider_connection_id
      and c.operating_entity_id=p_operating_entity_id and c.provider_code='stripe' and c.provider_account_id=a.provider_event_account_id
    where a.organization_id=p_organization_id and a.payment_id=p_payment_id and a.provider_status='succeeded'
  ) binding;
  if v_bindings<>1 or provider_account_id is null or provider_charge_id is null then
    raise exception using errcode='23514',message='REFUND_PROVIDER_BINDING_UNAVAILABLE';
  end if;
  return next;
end;
$$;
revoke all on function private.provider_refund_reconciliation_binding(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.get_provider_refund_reconciliation_context(
  p_organization_id uuid,p_payment_id uuid,p_refund_id uuid,p_actor_user_id uuid
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_refund record;
  v_binding record;
  v_context jsonb;
  v_checked_at timestamptz:=clock_timestamp();
begin
  if p_organization_id is null or p_actor_user_id is null
    or (private.active_organization_id() is not null and private.active_organization_id() is distinct from p_organization_id) then
    raise exception using errcode='42501',message='PROVIDER_REFUND_RECONCILIATION_SCOPE_DENIED';
  end if;

  select r.status,r.amount_minor,r.currency_code,r.provider_refund_id,r.corrective_journal_transaction_id,r.failure_code,
    p.status as payment_status,p.operating_entity_id,t.property_id into v_refund
  from public.payment_refunds r
  join public.payments p on p.organization_id=r.organization_id and p.id=r.payment_id and p.payment_source='provider'
  join public.tenancies t on t.organization_id=p.organization_id and t.id=p.tenancy_id
  join public.properties property on property.organization_id=t.organization_id and property.id=t.property_id
  where r.organization_id=p_organization_id and r.payment_id=p_payment_id and r.id=p_refund_id and r.created_by=p_actor_user_id;
  if not found then
    raise exception using errcode='P0002',message='PROVIDER_REFUND_NOT_FOUND';
  end if;

  -- Match has_property_access for the service-verified actor, without switching the session's claims.
  if not exists (
    select 1 from public.organization_memberships m
    join public.role_permissions rp on rp.role_code=m.role_code
    join public.role_definitions rd on rd.code=m.role_code
    where m.organization_id=p_organization_id and m.user_id=p_actor_user_id and m.status='active'
      and m.starts_at<=v_checked_at and (m.ends_at is null or m.ends_at>v_checked_at)
      and rp.permission_code in ('*','finance.manage')
      and (exists(select 1 from public.membership_property_scopes s where s.membership_id=m.id and s.property_id=v_refund.property_id)
        or (rd.organization_wide_allowed and not exists(select 1 from public.membership_property_scopes s where s.membership_id=m.id)))
  ) then
    raise exception using errcode='42501',message='PROVIDER_REFUND_RECONCILIATION_SCOPE_DENIED';
  end if;

  v_context:=jsonb_build_object('organizationId',p_organization_id,'actorUserId',p_actor_user_id,
    'paymentId',p_payment_id,'refundId',p_refund_id,'refundStatus',v_refund.status);
  if v_refund.status not in ('requested','pending') then
    return v_context||jsonb_build_object('paymentStatus',v_refund.payment_status,
      'correctiveJournalTransactionId',v_refund.corrective_journal_transaction_id,'failureCode',v_refund.failure_code);
  end if;

  select * into v_binding from private.provider_refund_reconciliation_binding(p_organization_id,p_payment_id,v_refund.operating_entity_id);
  return v_context||jsonb_build_object('amountMinor',v_refund.amount_minor,'currencyCode',v_refund.currency_code,
    'providerAccountId',v_binding.provider_account_id,'providerChargeId',v_binding.provider_charge_id,'providerRefundId',v_refund.provider_refund_id);
end;
$$;
revoke all on function public.get_provider_refund_reconciliation_context(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_provider_refund_reconciliation_context(uuid,uuid,uuid,uuid) to service_role;

create function public.reconcile_existing_provider_refund(
  p_organization_id uuid,p_payment_id uuid,p_refund_id uuid,p_actor_user_id uuid,
  p_provider_account_id text,p_provider_charge_id text,p_provider_refund_id text,p_provider_status text,
  p_failure_code text,p_failure_detail text,p_provider_created_at timestamptz
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_context jsonb;
  v_binding record;
  v_operating_entity_id uuid;
begin
  if p_organization_id is null or p_actor_user_id is null
    or (private.active_organization_id() is not null and private.active_organization_id() is distinct from p_organization_id) then
    raise exception using errcode='42501',message='PROVIDER_REFUND_RECONCILIATION_SCOPE_DENIED';
  end if;
  if p_provider_refund_id is null or p_provider_refund_id !~ '^re_[A-Za-z0-9]+$'
    or p_provider_status is null or p_provider_status not in ('pending','succeeded','failed') then
    raise exception using errcode='23514',message='INVALID_PROVIDER_REFUND_RESULT';
  end if;

  -- Serialize with staff revocation and the same payment/refund order used by canonical completion.
  perform private.lock_authority_write('staff',p_organization_id);
  perform pg_advisory_xact_lock(hashtextextended('provider-refund-payment|'||p_payment_id::text,0));
  select p.operating_entity_id into v_operating_entity_id from public.payments p
    where p.organization_id=p_organization_id and p.id=p_payment_id for update;
  v_context:=public.get_provider_refund_reconciliation_context(p_organization_id,p_payment_id,p_refund_id,p_actor_user_id);
  if v_context->>'refundStatus' in ('requested','pending') then
    if (v_context->>'providerAccountId') is distinct from p_provider_account_id
      or (v_context->>'providerChargeId') is distinct from p_provider_charge_id then
      raise exception using errcode='23505',message='PROVIDER_REFUND_BINDING_MISMATCH';
    end if;
  else
    -- A concurrent canonical completion may have won since the route retrieved the provider object.
    select * into v_binding from private.provider_refund_reconciliation_binding(p_organization_id,p_payment_id,v_operating_entity_id);
    if v_binding.provider_account_id is distinct from p_provider_account_id or v_binding.provider_charge_id is distinct from p_provider_charge_id then
      raise exception using errcode='23505',message='PROVIDER_REFUND_BINDING_MISMATCH';
    end if;
  end if;
  return public.complete_provider_refund(p_refund_id,p_provider_refund_id,p_provider_status,p_failure_code,p_failure_detail,p_provider_created_at);
end;
$$;
revoke all on function public.reconcile_existing_provider_refund(uuid,uuid,uuid,uuid,text,text,text,text,text,text,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function public.reconcile_existing_provider_refund(uuid,uuid,uuid,uuid,text,text,text,text,text,text,timestamptz)
  to service_role;

create or replace function public.get_payment_refund_eligibility(p_payment_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_result jsonb;
begin
  select jsonb_build_object(
    'canRefund',private.has_property_access(t.property_id,'finance.manage')
      and p.payment_source='provider' and p.status in ('succeeded','partially_refunded')
      and p.amount_minor-coalesce(refunds.reserved_minor,0)>0
      and exists(select 1 from public.payment_attempts a where a.payment_id=p.id and a.provider_status='succeeded' and a.provider_charge_id is not null),
    'refundableMinor',greatest(p.amount_minor-coalesce(refunds.reserved_minor,0),0),
    'refunds',coalesce((select jsonb_agg(jsonb_build_object(
      'refundId',r.id,'amountMinor',r.amount_minor,'status',r.status,'reason',r.reason,
      'requestedAt',r.requested_at,'completedAt',r.completed_at,
      'correctiveJournalTransactionId',r.corrective_journal_transaction_id,'failureCode',r.failure_code,
      'canCheckProviderStatus',r.status in ('requested','pending') and p.payment_source='provider'
        and r.created_by is not distinct from auth.uid() and private.has_property_access(t.property_id,'finance.manage')
    ) order by r.requested_at) from public.payment_refunds r where r.organization_id=p.organization_id and r.payment_id=p.id),'[]'::jsonb)
  ) into v_result
  from public.payments p join public.tenancies t on t.id=p.tenancy_id
  left join lateral (
    select sum(r.amount_minor) as reserved_minor from public.payment_refunds r
    where r.payment_id=p.id and r.status not in ('failed','canceled')
  ) refunds on true
  where p.id=p_payment_id and (
    private.has_property_access(t.property_id,'finance.read')
    or private.has_property_access(t.property_id,'finance.manage')
    or private.is_resident_for_tenancy(t.id)
  );
  if v_result is null then raise exception using errcode='P0002',message='PAYMENT_NOT_FOUND'; end if;
  return v_result;
end;
$$;

commit;
