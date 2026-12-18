begin;

-- Opening balances become payable charges.
--
-- A positive opening balance (lease activation, occupied/combined lease import, or the
-- opening_balances import leg) posts 1100 DR / 3900 CR and nothing else. Every way of paying —
-- record_manual_payment, the resident Stripe payment session, unapplied-cash application and
-- write-off — allocates against public.charges, so a resident who moved in owing money showed a
-- balance the operator could neither collect nor record a payment against.
--
-- Fix: whenever an opening_balance transaction debits accounts receivable (1100) for a tenancy,
-- create one open charge that points at that SAME journal transaction. No new journal is posted,
-- so the receivable balance (always derived from 1100 journal lines) does not change and nothing
-- is double counted; the charge only makes the existing receivable allocatable. A trigger on the
-- 1100 leg is the single choke point for all four write paths, so none of them can drift.
--
-- Negative opening balances (resident credit) stay as they are: a credit is not a charge.

create function private.create_opening_balance_charge()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_tx public.journal_transactions%rowtype;
  v_charge_id uuid := gen_random_uuid();
begin
  select * into v_tx from public.journal_transactions where id = new.journal_transaction_id;
  if v_tx.id is null or v_tx.transaction_type <> 'opening_balance' or v_tx.source_type <> 'tenancy' then
    return null;
  end if;
  if not exists (select 1 from public.ledger_accounts a where a.id = new.ledger_account_id and a.account_code = '1100') then
    return null;
  end if;

  insert into public.charges(
    id,organization_id,accounting_book_id,receivable_account_id,tenancy_id,charge_schedule_id,charge_type,description,
    due_date,amount_minor,currency_code,status,journal_transaction_id
  ) values (
    v_charge_id,new.organization_id,new.accounting_book_id,new.receivable_account_id,new.tenancy_id,null,'opening_balance','Opening balance',
    v_tx.effective_date,new.debit_minor,v_tx.currency_code,'open',v_tx.id
  );
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (new.organization_id,v_tx.created_by,case when v_tx.created_by is null then 'system' else 'user' end,'charge.posted','charge',v_charge_id,v_tx.correlation_id,
    jsonb_build_object('tenancyId',new.tenancy_id,'chargeType','opening_balance','amountMinor',new.debit_minor,'currencyCode',v_tx.currency_code,
      'dueDate',v_tx.effective_date,'journalTransactionId',v_tx.id));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (new.organization_id,'charge.posted','charge',v_charge_id,v_tx.correlation_id,
    jsonb_build_object('chargeId',v_charge_id,'amountMinor',new.debit_minor,'currency',v_tx.currency_code,'dueDate',v_tx.effective_date,'journalTransactionId',v_tx.id));
  return null;
end;
$$;
revoke all on function private.create_opening_balance_charge() from public,anon,authenticated,service_role;

create trigger create_opening_balance_charge
  after insert on public.journal_entries
  for each row
  when (new.debit_minor > 0 and new.tenancy_id is not null and new.receivable_account_id is not null)
  execute function private.create_opening_balance_charge();

-- Backfill opening balances posted before this migration. Only the part of the receivable that is
-- still owed and not already represented by an open charge becomes payable, so a balance that was
-- reduced some other way is never re-billed.
do $backfill$
declare
  v_row record;
  v_payable bigint;
  v_charge_id uuid;
begin
  for v_row in
    select e.organization_id,e.accounting_book_id,e.receivable_account_id,e.tenancy_id,e.debit_minor,
      jt.id as tx_id,jt.effective_date,jt.currency_code,jt.correlation_id
    from public.journal_entries e
    join public.journal_transactions jt on jt.id = e.journal_transaction_id
    join public.ledger_accounts a on a.id = e.ledger_account_id
    where jt.transaction_type = 'opening_balance' and jt.source_type = 'tenancy' and a.account_code = '1100'
      and e.debit_minor > 0 and e.tenancy_id is not null and e.receivable_account_id is not null
      and not exists (select 1 from public.charges c where c.journal_transaction_id = jt.id)
    order by jt.posted_at, jt.id
  loop
    select least(v_row.debit_minor, greatest(0,
      coalesce((select sum(x.debit_minor - x.credit_minor) from public.journal_entries x
        join public.ledger_accounts xa on xa.id = x.ledger_account_id
        where x.tenancy_id = v_row.tenancy_id and x.receivable_account_id = v_row.receivable_account_id and xa.account_code = '1100'), 0)
      - coalesce((select sum(c.amount_minor - coalesce((select sum(pa.amount_minor) from public.payment_allocations pa
          where pa.charge_id = c.id and pa.reversed_at is null), 0))
        from public.charges c where c.tenancy_id = v_row.tenancy_id and c.status in ('open','partially_paid')), 0)
    )) into v_payable;
    if v_payable > 0 then
      v_charge_id := gen_random_uuid();
      insert into public.charges(
        id,organization_id,accounting_book_id,receivable_account_id,tenancy_id,charge_schedule_id,charge_type,description,
        due_date,amount_minor,currency_code,status,journal_transaction_id
      ) values (
        v_charge_id,v_row.organization_id,v_row.accounting_book_id,v_row.receivable_account_id,v_row.tenancy_id,null,'opening_balance','Opening balance',
        v_row.effective_date,v_payable,v_row.currency_code,'open',v_row.tx_id
      );
      insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
      values (v_row.organization_id,'system','charge.posted','charge',v_charge_id,v_row.correlation_id,
        jsonb_build_object('tenancyId',v_row.tenancy_id,'chargeType','opening_balance','amountMinor',v_payable,'currencyCode',v_row.currency_code,
          'dueDate',v_row.effective_date,'journalTransactionId',v_row.tx_id,'backfilled',true));
    end if;
  end loop;
end
$backfill$;

commit;
