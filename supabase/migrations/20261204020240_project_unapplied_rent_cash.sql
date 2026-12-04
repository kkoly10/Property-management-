begin;

create or replace function public.get_payment_detail(p_organization_id uuid,p_payment_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_detail jsonb;
  v_payment public.payments%rowtype;
  v_property_id uuid;
  v_unapplied bigint;
  v_editable boolean;
  v_allocations jsonb := '[]'::jsonb;
  v_applications jsonb := '[]'::jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  v_detail := public.get_payment_detail(p_payment_id);
  select p.* into strict v_payment from public.payments p
  where p.organization_id=p_organization_id and p.id=p_payment_id;
  select t.property_id into strict v_property_id from public.tenancies t
  where t.organization_id=p_organization_id and t.id=v_payment.tenancy_id;
  v_unapplied := private.payment_unapplied_minor(p_organization_id,p_payment_id);
  v_editable := private.has_property_access(v_property_id,'finance.manage')
    and v_payment.payment_source='provider' and v_payment.status in ('succeeded','partially_refunded')
    and not exists(select 1 from public.payment_refunds r where r.payment_id=p_payment_id and r.status in ('pending','requested'));
  if v_editable then
    select coalesce(jsonb_agg(jsonb_build_object('chargeId',c.id,'description',c.description,'availableMinor',available.amount)
      order by c.due_date,c.id),'[]'::jsonb)
    into v_allocations
    from public.charges c
    cross join lateral (
      select c.amount_minor-coalesce((select sum(a.amount_minor) from public.payment_allocations a
        where a.charge_id=c.id and a.reversed_at is null),0)-private.reserved_rent_minor(p_organization_id,c.id) as amount
    ) available
    where v_unapplied>0 and c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id
      and c.accounting_book_id=v_payment.accounting_book_id and c.receivable_account_id=v_payment.receivable_account_id
      and c.currency_code=v_payment.currency_code and c.status in ('open','partially_paid')
      and lower(c.charge_type) not in ('security_deposit','deposit') and available.amount>0;
    select coalesce(jsonb_agg(jsonb_build_object('journalId',j.id,'amountMinor',j.metadata->'amountMinor',
      'postedAt',j.posted_at,'reason',j.metadata->>'reason') order by j.posted_at desc,j.id desc),'[]'::jsonb)
    into v_applications
    from public.journal_transactions j
    where j.organization_id=p_organization_id and j.unapplied_payment_id=p_payment_id
      and j.transaction_type='payment_unapplied_application'
      and (j.metadata->>'amountMinor')::bigint=(
        select sum(a.amount_minor)
        from public.payment_allocations a join public.charges c on c.organization_id=a.organization_id and c.id=a.charge_id
        where a.organization_id=p_organization_id and a.payment_id=p_payment_id and a.cash_application_journal_id=j.id
          and a.reversed_at is null and c.status in ('open','partially_paid','paid')
      );
  end if;
  return v_detail||jsonb_build_object('unappliedMinor',v_unapplied,'unappliedTargets',v_allocations,
    'reversibleCashApplications',v_applications);
end;
$$;

create or replace function public.get_settlement_reconciliation_workspace(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_allocation_conflicts jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  select coalesce(jsonb_agg(jsonb_build_object('paymentId',p.id,'paymentReference',p.public_reference,
    'amountMinor',case when cash.amount>0 then cash.amount else p.amount_minor end,
    'isBookedCash',cash.amount>0,'currencyCode',p.currency_code,'detectedAt',e.detected_at) order by e.detected_at,p.id),'[]'::jsonb)
  into v_allocation_conflicts
  from public.payments p
  join public.tenancies t on t.organization_id=p.organization_id and t.id=p.tenancy_id
  join (
    select payment_id,min(detected_at) as detected_at
    from (
      select allocation_conflict_payment_id as payment_id,received_at as detected_at from private.provider_webhook_events
      where organization_id=p_organization_id and allocation_conflict_payment_id is not null
      union all
      select unapplied_payment_id,posted_at from public.journal_transactions
      where organization_id=p_organization_id and unapplied_payment_id is not null
    ) candidates group by payment_id
  ) e on e.payment_id=p.id
  cross join lateral (select private.payment_unapplied_minor(p.organization_id,p.id) as amount) cash
  where p.organization_id=p_organization_id and (p.journal_transaction_id is null or cash.amount>0)
    and private.has_property_access(t.property_id,'finance.manage');
  return public.get_settlement_reconciliation_workspace()
    || jsonb_build_object('paymentAllocationConflicts',v_allocation_conflicts);
end;
$$;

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
    ) applied),'[]'::jsonb)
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
