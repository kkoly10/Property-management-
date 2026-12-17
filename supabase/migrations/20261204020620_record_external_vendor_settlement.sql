begin;

create table private.vendor_payable_settlements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  work_order_id uuid not null,
  vendor_id uuid not null,
  accounting_book_id uuid not null,
  cost_transaction_id uuid not null,
  settlement_transaction_id uuid not null,
  settled_on date not null,
  method text not null check (method in ('check','bank_transfer','cash')),
  external_reference text not null check (length(trim(external_reference)) between 3 and 120),
  operation_id uuid not null,
  actor_user_id uuid not null references auth.users(id),
  reversal_transaction_id uuid,
  reversal_operation_id uuid,
  reversal_actor_user_id uuid references auth.users(id),
  reversal_reason text,
  unique (organization_id,operation_id),
  unique (organization_id,reversal_operation_id),
  check (num_nonnulls(reversal_transaction_id,reversal_operation_id,reversal_actor_user_id,reversal_reason) in (0,4)),
  foreign key (organization_id,work_order_id) references public.work_orders(organization_id,id),
  foreign key (organization_id,vendor_id) references public.vendors(organization_id,id),
  foreign key (organization_id,accounting_book_id) references public.accounting_books(organization_id,id),
  foreign key (organization_id,cost_transaction_id) references public.journal_transactions(organization_id,id),
  foreign key (organization_id,settlement_transaction_id) references public.journal_transactions(organization_id,id),
  foreign key (organization_id,reversal_transaction_id) references public.journal_transactions(organization_id,id)
);
create unique index vendor_payable_settlement_current_idx
  on private.vendor_payable_settlements(cost_transaction_id) where reversal_transaction_id is null;
create unique index vendor_payable_external_reference_unique
  on private.vendor_payable_settlements(organization_id,accounting_book_id,vendor_id,method,lower(external_reference))
  where reversal_transaction_id is null;
alter table private.vendor_payable_settlements enable row level security;
revoke all on private.vendor_payable_settlements from public,anon,authenticated,service_role;

create view private.work_order_vendor_payables as
  select w.id as work_order_id,w.organization_id,w.vendor_id,w.property_id,w.unit_id,j.accounting_book_id,
    j.operating_entity_id,j.id as cost_transaction_id,j.effective_date,j.currency_code,e.ledger_account_id,e.credit_minor as amount_minor
  from public.work_orders w
  join public.journal_transactions j on j.organization_id=w.organization_id and j.source_id=w.id
    and j.source_type='work_order' and j.transaction_type='maintenance_cost' and j.metadata->>'vendorId'=w.vendor_id::text
  join public.journal_entries e on e.journal_transaction_id=j.id and e.organization_id=j.organization_id
    and e.accounting_book_id=j.accounting_book_id and e.property_id=w.property_id and e.credit_minor>0
  join public.ledger_accounts a on a.id=e.ledger_account_id and a.organization_id=e.organization_id
    and a.accounting_book_id=e.accounting_book_id and a.account_class='liability' and a.normal_balance='credit'
  where w.status in ('completed','closed') and not exists (
    select 1 from public.journal_entries other where other.organization_id=j.organization_id
      and other.journal_transaction_id=j.id and other.credit_minor>0 and other.id<>e.id
  ) and not exists (
    select 1 from public.journal_transactions r where r.reversal_of_transaction_id=j.id and r.organization_id=j.organization_id
  );
revoke all on private.work_order_vendor_payables from public,anon,authenticated,service_role;

create function public.get_work_order_vendor_settlement(p_organization_id uuid,p_work_order_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_payable private.work_order_vendor_payables%rowtype;
begin
  perform private.enter_organization_context(p_organization_id);
  select * into v_payable from private.work_order_vendor_payables v
    where v.organization_id=p_organization_id and v.work_order_id=p_work_order_id
      and (private.has_property_access(v.property_id,'finance.read') or private.has_property_access(v.property_id,'finance.manage'));
  if not found then return null; end if;
  return jsonb_build_object('amountMinor',v_payable.amount_minor::text,'currency',v_payable.currency_code,
    'costDate',v_payable.effective_date,
    'canManage',private.has_property_access(v_payable.property_id,'finance.manage'),
    'hasMfa',coalesce(auth.jwt()->>'aal','aal1')='aal2',
    'records',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'date',s.settled_on,'method',s.method,
      'externalReference',s.external_reference,'reversalReason',s.reversal_reason) order by s.settled_on desc,s.id desc)
      from (select * from private.vendor_payable_settlements where cost_transaction_id=v_payable.cost_transaction_id
        order by (reversal_transaction_id is null) desc,settled_on desc,id desc limit 25) s),'[]'::jsonb));
end;
$$;
revoke all on function public.get_work_order_vendor_settlement(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_work_order_vendor_settlement(uuid,uuid) to authenticated;

create function public.record_work_order_vendor_settlement(
  p_organization_id uuid,p_work_order_id uuid,p_operation_id uuid,p_settled_on date,p_method text,p_reference text,
  p_reverse_id uuid default null,p_reversal_reason text default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_payable private.work_order_vendor_payables%rowtype;
  v_record private.vendor_payable_settlements%rowtype;
  v_reference text:=nullif(trim(p_reference),'');
  v_reason text:=nullif(trim(p_reversal_reason),'');
  v_local_today date;
  v_actor uuid:=auth.uid();
  v_cash uuid;
  v_cash_code text;
  v_transaction uuid:=gen_random_uuid();
  v_id uuid:=gen_random_uuid();
  v_event text;
begin
  perform private.enter_organization_context(p_organization_id);
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then raise exception using errcode='42501',message='MFA_REQUIRED'; end if;
  if p_operation_id is null then raise exception using errcode='22023',message='INVALID_VENDOR_SETTLEMENT'; end if;
  perform private.lock_authority_write('staff',p_organization_id);
  select (now() at time zone p.time_zone)::date into v_local_today
    from public.work_orders w join public.properties p on p.organization_id=w.organization_id and p.id=w.property_id
    where w.organization_id=p_organization_id and w.id=p_work_order_id and private.has_property_access(w.property_id,'finance.manage')
    for update of w;
  if not found then raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED'; end if;
  select * into v_payable from private.work_order_vendor_payables
    where organization_id=p_organization_id and work_order_id=p_work_order_id;
  if not found then raise exception using errcode='P0002',message='VENDOR_PAYABLE_NOT_FOUND'; end if;
  if not exists(select 1 from public.accounting_books b where b.id=v_payable.accounting_book_id
    and b.organization_id=p_organization_id and b.status='open') then
    raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN';
  end if;

  if p_reverse_id is null then
    if p_settled_on is null or p_settled_on<v_payable.effective_date or p_settled_on>v_local_today
      or p_method is null or p_method not in ('check','bank_transfer','cash')
      or v_reference is null or length(v_reference) not between 3 and 120 or v_reason is not null then
      raise exception using errcode='22023',message='INVALID_VENDOR_SETTLEMENT';
    end if;
    select * into v_record from private.vendor_payable_settlements where organization_id=p_organization_id and operation_id=p_operation_id;
    if found then
      if v_record.work_order_id=p_work_order_id and v_record.actor_user_id=v_actor and v_record.settled_on=p_settled_on
        and v_record.method=p_method and v_record.external_reference=v_reference then return v_record.id; end if;
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    if exists(select 1 from private.vendor_payable_settlements where cost_transaction_id=v_payable.cost_transaction_id
      and reversal_transaction_id is null) then raise exception using errcode='23505',message='VENDOR_PAYABLE_ALREADY_SETTLED'; end if;
    v_cash_code:=case when p_method='cash' then '1000' else '1040' end;
    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
      values(p_organization_id,v_payable.accounting_book_id,v_cash_code,
        case when p_method='cash' then 'Cash on hand' else 'Operating cash clearing' end,'asset','debit')
      on conflict(accounting_book_id,account_code) do nothing;
    select id into v_cash from public.ledger_accounts where organization_id=p_organization_id
      and accounting_book_id=v_payable.accounting_book_id and account_code=v_cash_code and account_class='asset'
      and normal_balance='debit' and status='active';
    if not found then raise exception using errcode='23514',message='LEDGER_ACCOUNT_CONFLICT'; end if;

    insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,transaction_type,
      effective_date,source_type,source_id,idempotency_key,currency_code,correlation_id,created_by,metadata)
      values(v_transaction,p_organization_id,v_payable.operating_entity_id,v_payable.accounting_book_id,'vendor_payable_settlement',
        p_settled_on,'vendor_payable_settlement',v_id,'vendor-settlement:'||p_operation_id,v_payable.currency_code,
        p_operation_id,v_actor,jsonb_build_object('costTransactionId',v_payable.cost_transaction_id,'vendorId',v_payable.vendor_id));
    insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,
      debit_minor,credit_minor,property_id,unit_id,memo)
      values(v_transaction,p_organization_id,v_payable.accounting_book_id,v_payable.ledger_account_id,
        v_payable.amount_minor,0,v_payable.property_id,v_payable.unit_id,'Discharge vendor payable'),
        (v_transaction,p_organization_id,v_payable.accounting_book_id,v_cash,0,v_payable.amount_minor,
          v_payable.property_id,v_payable.unit_id,'Externally paid vendor cost');
    insert into private.vendor_payable_settlements(id,organization_id,work_order_id,vendor_id,accounting_book_id,cost_transaction_id,
      settlement_transaction_id,settled_on,method,external_reference,operation_id,actor_user_id)
      values(v_id,p_organization_id,p_work_order_id,v_payable.vendor_id,v_payable.accounting_book_id,v_payable.cost_transaction_id,
        v_transaction,p_settled_on,p_method,v_reference,p_operation_id,v_actor);
    v_event:='vendor_payable.settlement_recorded';
  else
    if v_reason is null or length(v_reason) not between 8 and 300 or p_settled_on is not null or p_method is not null or v_reference is not null then
      raise exception using errcode='22023',message='INVALID_VENDOR_SETTLEMENT';
    end if;
    select * into v_record from private.vendor_payable_settlements where organization_id=p_organization_id
      and work_order_id=p_work_order_id and id=p_reverse_id;
    if not found then raise exception using errcode='P0002',message='VENDOR_SETTLEMENT_NOT_FOUND'; end if;
    v_id:=v_record.id;
    if v_record.reversal_transaction_id is not null then
      if v_record.reversal_operation_id=p_operation_id and v_record.reversal_actor_user_id=v_actor
        and v_record.reversal_reason=v_reason then return v_id; end if;
      raise exception using errcode='23505',message='VENDOR_SETTLEMENT_ALREADY_REVERSED';
    end if;

    insert into public.journal_transactions(id,organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,
      source_type,source_id,idempotency_key,currency_code,correlation_id,reversal_of_transaction_id,created_by)
      values(v_transaction,p_organization_id,v_payable.operating_entity_id,v_payable.accounting_book_id,'vendor_payable_settlement_reversal',
        v_local_today,'vendor_payable_settlement',v_id,'vendor-settlement-reversal:'||p_operation_id,v_payable.currency_code,
        p_operation_id,v_record.settlement_transaction_id,v_actor);
    insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,
      debit_minor,credit_minor,property_id,unit_id,memo)
      select v_transaction,e.organization_id,e.accounting_book_id,e.ledger_account_id,e.credit_minor,e.debit_minor,
        e.property_id,e.unit_id,'Reverse external vendor settlement'
      from public.journal_entries e where e.organization_id=p_organization_id and e.journal_transaction_id=v_record.settlement_transaction_id;
    update private.vendor_payable_settlements set reversal_transaction_id=v_transaction,reversal_operation_id=p_operation_id,
      reversal_actor_user_id=v_actor,reversal_reason=v_reason where id=v_id;
    v_event:='vendor_payable.settlement_reversed';
  end if;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,after_data)
    values(p_organization_id,v_actor,'user',v_event,'work_order',p_work_order_id,p_operation_id,v_reason,
      jsonb_build_object('settlementId',v_id,'journalTransactionId',v_transaction,'amountMinor',v_payable.amount_minor,'currency',v_payable.currency_code));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(p_organization_id,v_event,'work_order',p_work_order_id,p_operation_id,
      jsonb_build_object('settlementId',v_id,'journalTransactionId',v_transaction));
  return v_id;
end;
$$;
revoke all on function public.record_work_order_vendor_settlement(uuid,uuid,uuid,date,text,text,uuid,text) from public,anon,service_role;
grant execute on function public.record_work_order_vendor_settlement(uuid,uuid,uuid,date,text,text,uuid,text) to authenticated;

commit;
