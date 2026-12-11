begin;

create or replace function public.get_payment_receipt(p_document_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  select jsonb_build_object(
    'documentId',pay.receipt_document_id,'paymentId',pay.id,'publicReference',pay.public_reference,
    'organizationName',o.display_name,'propertyName',p.name,'unitCode',u.unit_code,'householdName',h.display_name,
    'source',pay.payment_source,'amountMinor',pay.amount_minor,'currencyCode',pay.currency_code,'status',pay.status,
    'reconciliationStatus',pay.reconciliation_status,
    'unappliedMinor',private.payment_unapplied_minor(pay.organization_id,pay.id),'receivedAt',pay.received_at,'reason',pay.manual_reason,
    'externalReference',pay.manual_external_reference,'generatedAt',d.created_at,
    'allocations',coalesce((select jsonb_agg(jsonb_build_object(
      'chargeId',applied.id,'description',applied.description,'dueDate',applied.due_date,'amountMinor',applied.amount_minor
    ) order by applied.due_date,applied.id) from (
      select c.id,c.description,c.due_date,sum(pa.amount_minor) as amount_minor
      from public.payment_allocations pa join public.charges c on c.organization_id=pa.organization_id and c.id=pa.charge_id
      where pa.organization_id=pay.organization_id and pa.payment_id=pay.id and pa.reversed_at is null group by c.id
    ) applied),'[]'::jsonb),
    'postedAdjustments',coalesce((select jsonb_agg(jsonb_build_object(
      'kind',a.kind,'amountMinor',a.amount_minor,'currencyCode',a.currency_code,'effectiveOn',j.effective_date
    ) order by j.effective_date,j.posted_at,j.id)
    from (
      select 'refund'::text as kind,r.amount_minor,r.currency_code,r.corrective_journal_transaction_id as journal_id,
        'payment_refund'::text as source_type,r.id as source_id
      from public.payment_refunds r
      where r.organization_id=pay.organization_id and r.payment_id=pay.id and r.status='succeeded'
      union all
      select movement.kind,b.amount_minor,b.currency_code,movement.journal_id,'payment_dispute',b.id
      from public.payment_disputes b
      cross join lateral (values('bank_return',b.reversal_journal_transaction_id),
        ('bank_return_recovery',b.recovery_journal_transaction_id)) movement(kind,journal_id)
      where b.organization_id=pay.organization_id and b.payment_id=pay.id and b.dispute_kind='return'
    ) a join public.journal_transactions j on j.organization_id=pay.organization_id and j.id=a.journal_id
      and j.accounting_book_id=pay.accounting_book_id and j.currency_code=a.currency_code
      and j.source_type=a.source_type and j.source_id=a.source_id
    where pay.payment_source='provider' and a.currency_code=pay.currency_code),'[]'::jsonb)
    || coalesce((select jsonb_agg(jsonb_build_object(
      'kind',case j.transaction_type when 'return' then 'manual_payment_return' else 'manual_payment_reversal' end,
      'amountMinor',receivable.amount_minor,'currencyCode',j.currency_code,'effectiveOn',j.effective_date
    ) order by j.effective_date,j.posted_at,j.id)
    from public.journal_transactions j
    cross join lateral (
      select sum(e.debit_minor) as amount_minor
      from public.journal_entries e
      join public.ledger_accounts account on account.organization_id=e.organization_id
        and account.accounting_book_id=e.accounting_book_id and account.id=e.ledger_account_id
      where e.organization_id=pay.organization_id and e.accounting_book_id=pay.accounting_book_id
        and e.journal_transaction_id=j.id and e.property_id=t.property_id and e.unit_id=t.unit_id
        and e.tenancy_id=pay.tenancy_id and e.receivable_account_id=pay.receivable_account_id
        and account.account_code='1100' and e.debit_minor>0
    ) receivable
    where pay.payment_source<>'provider' and j.organization_id=pay.organization_id
      and j.operating_entity_id=pay.operating_entity_id and j.accounting_book_id=pay.accounting_book_id
      and j.currency_code=pay.currency_code and j.source_type='payment_correction' and j.source_id=pay.id
      and j.transaction_type in ('return','reversal') and j.reversal_of_transaction_id=pay.journal_transaction_id
      and receivable.amount_minor>0),'[]'::jsonb)
  ) into v_result
  from public.payments pay join public.documents d on d.id=pay.receipt_document_id
  join public.organizations o on o.id=pay.organization_id join public.tenancies t on t.id=pay.tenancy_id
  join public.properties p on p.id=t.property_id join public.units u on u.id=t.unit_id join public.households h on h.id=t.household_id
  where pay.receipt_document_id=p_document_id
    and (private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage') or private.can_access_tenancy_finances(t.id,auth.uid()));
  if v_result is null then raise exception using errcode='P0002',message='RECEIPT_NOT_FOUND'; end if;
  return v_result;
end;
$$;

commit;
