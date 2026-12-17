begin;

create or replace function private.enforce_payment_allocation_lifecycle()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op='DELETE' then
    raise exception using errcode='55000',message='PAYMENT_ALLOCATION_APPEND_ONLY';
  end if;
  if new.organization_id is distinct from old.organization_id
    or new.payment_id is distinct from old.payment_id
    or new.charge_id is distinct from old.charge_id
    or new.amount_minor is distinct from old.amount_minor
    or new.allocated_at is distinct from old.allocated_at
    or new.allocated_by is distinct from old.allocated_by
    or new.cash_application_journal_id is distinct from old.cash_application_journal_id
    or old.reversed_at is not null
    or new.reversed_at is null
    or length(trim(coalesce(new.reversal_reason,'')))<3 then
    raise exception using errcode='55000',message='PAYMENT_ALLOCATION_APPEND_ONLY';
  end if;
  return new;
end;
$$;

create function public.transition_unapplied_rent_cash(
  p_organization_id uuid,
  p_payment_id uuid,
  p_expected_version integer,
  p_action text,
  p_allocations jsonb,
  p_application_journal_id uuid,
  p_reason text,
  p_operation_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_scope text;
  v_payment public.payments%rowtype;
  v_tenancy public.tenancies%rowtype;
  v_property public.properties%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_reason text := btrim(coalesce(p_reason,''));
  v_request_hash text;
  v_allocations jsonb;
  v_allocation_count integer;
  v_original_amount bigint;
  v_amount bigint;
  v_unapplied_minor bigint;
  v_unapplied_account uuid;
  v_receivable_account uuid;
  v_charge_ids uuid[];
  v_journal uuid := gen_random_uuid();
  v_event_type text;
  v_correlation uuid := gen_random_uuid();
  v_response jsonb;
  v_now timestamptz;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_operation_key is null or p_expected_version is null or p_expected_version<1 or p_payment_id is null
    or length(v_reason) not between 3 and 1000 or p_action is null or p_action not in ('apply','reverse') then
    raise exception using errcode='22023',message='INVALID_CASH_APPLICATION';
  end if;
  if p_action='apply' then
    if p_application_journal_id is not null or jsonb_typeof(p_allocations) is distinct from 'array' then
      raise exception using errcode='22023',message='INVALID_CASH_ALLOCATION';
    end if;
    if jsonb_array_length(p_allocations) not between 1 and 100 or exists(
      select 1 from jsonb_array_elements(p_allocations) a
      where jsonb_typeof(a)<>'object' or coalesce(a->>'amountMinor','') !~ '^[1-9][0-9]{0,15}$'
        or coalesce(a->>'chargeId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    ) then raise exception using errcode='22023',message='INVALID_CASH_ALLOCATION'; end if;
    select jsonb_agg(jsonb_build_object('chargeId',charge_id,'amountMinor',amount) order by charge_id),
      array_agg(charge_id order by charge_id),count(*)::integer,sum(amount)::bigint
    into v_allocations,v_charge_ids,v_allocation_count,v_amount
    from (select (a->>'chargeId')::uuid charge_id,(a->>'amountMinor')::bigint amount from jsonb_array_elements(p_allocations) a) requested;
    if (select count(distinct charge_id) from unnest(v_charge_ids) as charge_id)<>v_allocation_count
      or v_amount>9007199254740991 then
      raise exception using errcode='22023',message='INVALID_CASH_ALLOCATION';
    end if;
  elsif p_application_journal_id is null or p_allocations is not null then
    raise exception using errcode='22023',message='INVALID_CASH_APPLICATION_REVERSAL';
  end if;

  select p.* into v_payment from public.payments p
  where p.organization_id=p_organization_id and p.id=p_payment_id and p.payment_source='provider';
  if not found then raise exception using errcode='P0002',message='PAYMENT_NOT_FOUND'; end if;
  select t.* into strict v_tenancy from public.tenancies t
  where t.organization_id=p_organization_id and t.id=v_payment.tenancy_id;
  if not private.has_property_access(v_tenancy.property_id,'finance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_actor_scope:='user:'||v_actor::text;
  v_request_hash:=encode(sha256(convert_to(jsonb_build_array(p_payment_id,p_expected_version,p_action,
    v_allocations,p_application_journal_id,v_reason)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',p_organization_id,v_actor_scope,'TransitionUnappliedRentCash',p_operation_key),0));
  select r.* into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_scope=v_actor_scope
    and r.route='TransitionUnappliedRentCash' and r.idempotency_key=p_operation_key::text;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    return v_previous.response_body;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stripe-payment|'||p_payment_id::text,0));
  select p.* into strict v_payment from public.payments p
  where p.organization_id=p_organization_id and p.id=p_payment_id for update;
  if v_payment.version<>p_expected_version then
    raise exception using errcode='40001',message='PAYMENT_VERSION_CONFLICT';
  end if;
  if v_payment.status not in ('succeeded','partially_refunded') or v_payment.journal_transaction_id is null
    or exists(select 1 from public.payment_refunds r where r.payment_id=p_payment_id and r.status in ('requested','pending')) then
    raise exception using errcode='23514',message='PAYMENT_CASH_NOT_EDITABLE';
  end if;
  if not exists(select 1 from public.accounting_books b where b.organization_id=p_organization_id
    and b.id=v_payment.accounting_book_id and b.status='open') then
    raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN';
  end if;
  select p.* into strict v_property from public.properties p
  where p.organization_id=p_organization_id and p.id=v_tenancy.property_id;
  v_unapplied_minor:=private.payment_unapplied_minor(p_organization_id,p_payment_id);
  if p_action='apply' then
    if v_amount>v_unapplied_minor then raise exception using errcode='23514',message='UNAPPLIED_CASH_EXCEEDED'; end if;
    perform c.id from public.charges c
    where c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id and c.id=any(v_charge_ids)
    order by c.id for update;
    if (
      select count(*) from public.charges c
      where c.id=any(v_charge_ids) and c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id
        and c.accounting_book_id=v_payment.accounting_book_id and c.receivable_account_id=v_payment.receivable_account_id
        and c.currency_code=v_payment.currency_code and c.status in ('open','partially_paid')
        and lower(c.charge_type) not in ('security_deposit','deposit')
    )<>v_allocation_count then
      raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE';
    end if;
    if exists(
      select 1 from jsonb_to_recordset(v_allocations) a("chargeId" uuid,"amountMinor" bigint)
      join public.charges c on c.id=a."chargeId"
      where a."amountMinor">c.amount_minor
        -coalesce((select sum(pa.amount_minor) from public.payment_allocations pa
          where pa.charge_id=c.id and pa.reversed_at is null),0)
        -private.reserved_rent_minor(p_organization_id,c.id)
    ) then raise exception using errcode='23514',message='ALLOCATION_EXCEEDS_AVAILABLE'; end if;
    v_event_type:='payment.unapplied_allocated';
  else
    select sum(e.debit_minor)::bigint into v_original_amount
    from public.journal_transactions j
    join public.journal_entries e on e.organization_id=j.organization_id and e.journal_transaction_id=j.id
    join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
      and a.accounting_book_id=e.accounting_book_id and a.account_code='2010'
    where j.organization_id=p_organization_id and j.id=p_application_journal_id
      and j.unapplied_payment_id=p_payment_id and j.transaction_type='payment_unapplied_application';
    if v_original_amount is null or v_original_amount<=0 then
      raise exception using errcode='P0002',message='CASH_APPLICATION_NOT_FOUND';
    end if;
    select coalesce(sum(a.amount_minor),0)::bigint,array_agg(a.charge_id order by a.charge_id)
    into v_amount,v_charge_ids
    from public.payment_allocations a
    where a.organization_id=p_organization_id and a.payment_id=p_payment_id and a.reversed_at is null
      and a.cash_application_journal_id=p_application_journal_id;
    if v_amount<>v_original_amount then
      raise exception using errcode='23514',message='CASH_APPLICATION_CHANGED';
    end if;
    perform c.id from public.charges c
    where c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id and c.id=any(v_charge_ids)
    order by c.id for update;
    if exists(select 1 from public.charges c where c.organization_id=p_organization_id
      and c.id=any(v_charge_ids) and c.status not in ('open','partially_paid','paid')) then
      raise exception using errcode='23514',message='ALLOCATION_CHARGE_NOT_AVAILABLE';
    end if;
    v_event_type:='payment.unapplied_allocation_reversed';
  end if;

  v_now:=clock_timestamp();
  v_unapplied_account:=private.unapplied_cash_account_id(p_organization_id,v_payment.accounting_book_id);
  select a.id into v_receivable_account from public.ledger_accounts a
  where a.organization_id=p_organization_id and a.accounting_book_id=v_payment.accounting_book_id
    and a.account_code='1100' and a.account_class='asset' and a.normal_balance='debit' and a.status='active';
  if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT',detail='1100'; end if;

  insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,transaction_type,
    effective_date,source_type,source_id,idempotency_key,currency_code,correlation_id,
    reversal_of_transaction_id,created_by,metadata,unapplied_payment_id)
  values(v_journal,p_organization_id,v_payment.operating_entity_id,v_payment.accounting_book_id,
    case when p_action='apply' then 'payment_unapplied_application' else 'payment_unapplied_application_reversed' end,
    (v_now at time zone v_property.time_zone)::date,'payment',p_payment_id,
    'unapplied-rent-cash:'||p_operation_key,v_payment.currency_code,v_correlation,p_application_journal_id,v_actor,
    jsonb_build_object('paymentId',p_payment_id,'amountMinor',v_amount,'reason',v_reason,
      'requestedAllocations',v_allocations,'chargeIds',v_charge_ids),p_payment_id);
  insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,
    debit_minor,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
  values
    (v_journal,p_organization_id,v_payment.accounting_book_id,v_unapplied_account,
      case when p_action='apply' then v_amount else 0 end,case when p_action='reverse' then v_amount else 0 end,
      v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,v_reason),
    (v_journal,p_organization_id,v_payment.accounting_book_id,v_receivable_account,
      case when p_action='reverse' then v_amount else 0 end,case when p_action='apply' then v_amount else 0 end,
      v_property.id,v_tenancy.unit_id,v_tenancy.id,v_payment.receivable_account_id,v_reason);

  if p_action='apply' then
    insert into public.payment_allocations(organization_id,payment_id,charge_id,amount_minor,allocated_by,allocated_at,cash_application_journal_id)
    select p_organization_id,p_payment_id,a."chargeId",a."amountMinor",v_actor,v_now,v_journal
    from jsonb_to_recordset(v_allocations) a("chargeId" uuid,"amountMinor" bigint);
    v_unapplied_minor:=v_unapplied_minor-v_amount;
  else
    update public.payment_allocations set reversed_at=v_now,reversal_reason=v_reason
    where organization_id=p_organization_id and payment_id=p_payment_id
      and cash_application_journal_id=p_application_journal_id and reversed_at is null;
    v_unapplied_minor:=v_unapplied_minor+v_amount;
  end if;
  update public.charges c set status=case
    when totals.allocated_minor=0 then 'open'::public.charge_status
    when totals.allocated_minor=c.amount_minor then 'paid'::public.charge_status
    else 'partially_paid'::public.charge_status end
  from (
    select selected.charge_id,coalesce(sum(a.amount_minor) filter (where a.reversed_at is null),0) as allocated_minor
    from unnest(v_charge_ids) selected(charge_id)
    left join public.payment_allocations a on a.charge_id=selected.charge_id
    group by selected.charge_id
  ) totals where c.organization_id=p_organization_id and c.id=totals.charge_id;
  update public.payments p set version=version+1 where p.id=p_payment_id;

  v_response:=jsonb_build_object('paymentId',p_payment_id,'action',p_action,'journalTransactionId',v_journal,
    'amountMinor',v_amount,'unappliedMinor',v_unapplied_minor,'version',v_payment.version+1);
  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,
    request_hash,state,response_status,response_body,resource_type,resource_id,expires_at,completed_at)
  values(p_organization_id,v_actor,v_actor_scope,'TransitionUnappliedRentCash',p_operation_key::text,
    v_request_hash,'completed',201,v_response,'payment',p_payment_id,now()+interval '24 hours',now());
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,after_data)
  values(p_organization_id,v_actor,'user',v_event_type,'payment',p_payment_id,v_correlation,v_reason,v_response);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,v_event_type,'payment',p_payment_id,v_correlation,v_response);
  return v_response;
end;
$$;
revoke all on function public.transition_unapplied_rent_cash(uuid,uuid,integer,text,jsonb,uuid,text,uuid) from public,anon,service_role;
grant execute on function public.transition_unapplied_rent_cash(uuid,uuid,integer,text,jsonb,uuid,text,uuid) to authenticated;

commit;
