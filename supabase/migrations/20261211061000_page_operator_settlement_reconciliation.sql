begin;

create index settlement_batches_operator_page_idx on public.settlement_batches
  (organization_id,(coalesce(received_at,provider_created_at)) desc,id desc);
create index reconciliation_exceptions_operator_open_page_idx on public.reconciliation_exceptions
  (organization_id,detected_at desc,id desc) where status in ('open','escalated');

create function public.get_operator_settlement_reconciliation_page(p_organization_id uuid,
  p_batch_after_id uuid,p_batch_after_at timestamptz,p_exception_after_id uuid,p_exception_after_at timestamptz,
  p_conflict_after_id uuid,p_conflict_after_at timestamptz,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_finance boolean;
  v_history boolean;
begin
  if private.active_organization_id() is not null and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_SETTLEMENT_RECONCILIATION_LIMIT';
  end if;
  v_finance:=private.has_org_permission(p_organization_id,'finance.manage');
  v_history:=private.has_unscoped_org_permission(p_organization_id,'finance.manage');

  return (
    with batch_totals as (
      select count(*) as total,count(*) filter (where b.reconciliation_status<>'reconciled') as pending
      from public.settlement_batches b where v_finance and b.organization_id=p_organization_id
    ), exception_totals as (
      select count(*) as total from public.reconciliation_exceptions e
      where v_finance and e.organization_id=p_organization_id and e.status in ('open','escalated')
    ), conflict_dates as (
      select payment_id,min(detected_at) as detected_at from (
        select allocation_conflict_payment_id as payment_id,received_at as detected_at from private.provider_webhook_events
        where organization_id=p_organization_id and allocation_conflict_payment_id is not null
        union all
        select unapplied_payment_id,posted_at from public.journal_transactions
        where organization_id=p_organization_id and unapplied_payment_id is not null
      ) candidates group by payment_id
    ), scoped_conflicts as materialized (
      select p.id,p.public_reference,p.amount_minor,p.currency_code,p.journal_transaction_id,d.detected_at
      from conflict_dates d join public.payments p on p.id=d.payment_id and p.organization_id=p_organization_id
      join public.tenancies t on t.id=p.tenancy_id and t.organization_id=p.organization_id
      where private.has_property_access(t.property_id,'finance.manage')
    ), conflicts as materialized (
      select p.id,p.public_reference,p.currency_code,p.detected_at,
        case when cash.amount>0 then cash.amount else p.amount_minor end as amount_minor,cash.amount>0 as booked
      from scoped_conflicts p
      cross join lateral (select private.payment_unapplied_minor(p_organization_id,p.id) as amount) cash
      where p.journal_transaction_id is null or cash.amount>0
    ), cursors as (
      select
        ((p_batch_after_id is null and p_batch_after_at is null) or exists (
          select 1 from public.settlement_batches b where v_finance and b.organization_id=p_organization_id
            and b.id=p_batch_after_id and coalesce(b.received_at,b.provider_created_at)=p_batch_after_at)) as batch_ok,
        ((p_exception_after_id is null and p_exception_after_at is null) or exists (
          select 1 from public.reconciliation_exceptions e where v_finance and e.organization_id=p_organization_id
            and e.status in ('open','escalated') and e.id=p_exception_after_id and e.detected_at=p_exception_after_at)) as exception_ok,
        ((p_conflict_after_id is null and p_conflict_after_at is null) or exists (
          select 1 from conflicts c where c.id=p_conflict_after_id and c.detected_at=p_conflict_after_at)) as conflict_ok
    ), batch_candidates as materialized (
      select b.*,coalesce(b.received_at,b.provider_created_at) as sort_at from public.settlement_batches b,cursors
      where v_finance and b.organization_id=p_organization_id and cursors.batch_ok
        and (p_batch_after_id is null or (coalesce(b.received_at,b.provider_created_at),b.id)<(p_batch_after_at,p_batch_after_id))
      order by sort_at desc,b.id desc limit p_limit+1
    ), exception_candidates as materialized (
      select e.* from public.reconciliation_exceptions e,cursors
      where v_finance and e.organization_id=p_organization_id and e.status in ('open','escalated') and cursors.exception_ok
        and (p_exception_after_id is null or (e.detected_at,e.id)<(p_exception_after_at,p_exception_after_id))
      order by e.detected_at desc,e.id desc limit p_limit+1
    ), conflict_candidates as materialized (
      select c.* from conflicts c,cursors where cursors.conflict_ok
        and (p_conflict_after_id is null or (c.detected_at,c.id)>(p_conflict_after_at,p_conflict_after_id))
      order by c.detected_at,c.id limit p_limit+1
    )
    select jsonb_build_object(
      'settlements',jsonb_build_object('total',case when v_finance then bt.total end,
        'pendingTotal',case when v_finance then bt.pending end,'invalidCursor',not cursors.batch_ok,
        'hasMore',(select count(*)>p_limit from batch_candidates),'items',coalesce((
          select jsonb_agg(jsonb_build_object('settlementId',b.id,'publicReference',b.public_reference,
            'providerStatus',b.provider_status,'reconciliationStatus',b.reconciliation_status,'grossMinor',b.gross_minor,
            'feeMinor',b.fee_minor,'netMinor',b.net_minor,'currencyCode',b.currency_code,'expectedArrivalDate',b.expected_arrival_date,
            'receivedAt',b.received_at,'sortAt',b.sort_at,'canReadResolutionHistory',v_history,
            'itemCount',i.item_count,'matchedCount',i.matched_count) order by b.sort_at desc,b.id desc)
          from (select * from batch_candidates order by sort_at desc,id desc limit p_limit) b
          cross join lateral (select count(*) as item_count,count(*) filter (where payment_id is not null) as matched_count
            from public.settlement_items where organization_id=b.organization_id and settlement_batch_id=b.id) i
        ),'[]'::jsonb)),
      'exceptions',jsonb_build_object('total',case when v_finance then et.total end,'invalidCursor',not cursors.exception_ok,
        'hasMore',(select count(*)>p_limit from exception_candidates),'items',coalesce((
          select jsonb_agg(jsonb_build_object('exceptionId',e.id,'organizationId',e.organization_id,
            'settlementId',e.settlement_batch_id,'settlementReference',b.public_reference,'paymentId',e.payment_id,
            'paymentReference',p.public_reference,'exceptionType',e.exception_type,'status',e.status,'expectedMinor',e.expected_minor,
            'actualMinor',e.actual_minor,'currencyCode',e.currency_code,'detail',e.detail,'sortAt',e.detected_at) order by e.detected_at desc,e.id desc)
          from (select * from exception_candidates order by detected_at desc,id desc limit p_limit) e
          join public.settlement_batches b on b.organization_id=e.organization_id and b.id=e.settlement_batch_id
          left join public.payments p on p.organization_id=e.organization_id and p.id=e.payment_id
        ),'[]'::jsonb)),
      'conflicts',jsonb_build_object('total',(select count(*) from conflicts),'invalidCursor',not cursors.conflict_ok,
        'hasMore',(select count(*)>p_limit from conflict_candidates),'items',coalesce((
          select jsonb_agg(jsonb_build_object('paymentId',c.id,'paymentReference',c.public_reference,'amountMinor',c.amount_minor,
            'isBookedCash',c.booked,'currencyCode',c.currency_code,'sortAt',c.detected_at) order by c.detected_at,c.id)
          from (select * from conflict_candidates order by detected_at,id limit p_limit) c
        ),'[]'::jsonb))
    ) from cursors,batch_totals bt,exception_totals et
  );
end;
$$;

revoke all on function public.get_operator_settlement_reconciliation_page(uuid,uuid,timestamptz,uuid,timestamptz,uuid,timestamptz,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_settlement_reconciliation_page(uuid,uuid,timestamptz,uuid,timestamptz,uuid,timestamptz,integer)
  to authenticated;

commit;
