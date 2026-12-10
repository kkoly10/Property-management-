begin;

create or replace function public.get_operator_payment_summary()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object(
    'paymentId',pay.id,'publicReference',pay.public_reference,'propertyName',p.name,'unitCode',u.unit_code,'householdName',h.display_name,
    'source',pay.payment_source,'amountMinor',pay.amount_minor,'currencyCode',pay.currency_code,'status',pay.status,
    'reconciliationStatus',pay.reconciliation_status,'receivedAt',pay.received_at,'allocatedMinor',coalesce(a.allocated_minor,0),
    'unappliedMinor',case when pay.payment_source='provider' and pay.journal_transaction_id is not null
      then private.payment_unapplied_minor(pay.organization_id,pay.id) else 0 end,
    'externalReference',pay.manual_external_reference,'receiptDocumentId',pay.receipt_document_id
  ) order by pay.received_at desc,pay.created_at desc),'[]'::jsonb))
  from public.payments pay
  join public.tenancies t on t.id=pay.tenancy_id
  join public.properties p on p.id=t.property_id
  join public.units u on u.id=t.unit_id
  join public.households h on h.id=t.household_id
  left join lateral (select sum(pa.amount_minor) as allocated_minor from public.payment_allocations pa where pa.payment_id=pay.id and pa.reversed_at is null) a on true
  where private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage')
$$;

commit;
