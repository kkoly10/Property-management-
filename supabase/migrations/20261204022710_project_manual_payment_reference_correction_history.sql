begin;

-- The scoped operator detail may display only the exact reference delta from a recorded correction.
create or replace function public.get_payment_detail(p_organization_id uuid,p_payment_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_detail jsonb;
  v_payment public.payments%rowtype;
  v_property_id uuid;
  v_unapplied bigint;
  v_can_manage boolean;
  v_editable boolean;
  v_corrections jsonb;
  v_allocations jsonb := '[]'::jsonb;
  v_applications jsonb := '[]'::jsonb;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  v_detail := public.get_payment_detail(p_payment_id);
  select p.* into strict v_payment from public.payments p
  where p.organization_id=p_organization_id and p.id=p_payment_id;
  select t.property_id into strict v_property_id from public.tenancies t
  where t.organization_id=p_organization_id and t.id=v_payment.tenancy_id;
  v_unapplied := private.payment_unapplied_minor(p_organization_id,p_payment_id);
  v_can_manage := private.has_property_access(v_property_id,'finance.manage');
  v_editable := v_can_manage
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
  if v_can_manage and v_payment.payment_source<>'provider' and jsonb_array_length(v_detail->'corrections')>0 then
    select jsonb_agg(case when a.id is null then item.value
      else item.value||jsonb_build_object('referenceChange',jsonb_build_object(
        'before',a.before_data->'externalReference','after',a.after_data->'externalReference'
      )) end order by item.ordinality)
    into v_corrections
    from jsonb_array_elements(v_detail->'corrections') with ordinality as item(value,ordinality)
    left join audit.audit_events a on a.id=(item.value->>'correctionId')::uuid
      and a.organization_id=p_organization_id and a.resource_type='payment' and a.resource_id=p_payment_id
      and a.action_code='payment.corrected' and a.after_data->>'correctionType'='metadata_correction'
      and a.after_data->'version'=item.value->'version'
      and jsonb_typeof(a.before_data->'externalReference') in ('string','null')
      and jsonb_typeof(a.after_data->'externalReference') in ('string','null')
      and a.before_data->'externalReference' is distinct from a.after_data->'externalReference';
    v_detail := jsonb_set(v_detail,'{corrections}',v_corrections);
  end if;
  return v_detail||jsonb_build_object('unappliedMinor',v_unapplied,'unappliedTargets',v_allocations,
    'reversibleCashApplications',v_applications);
end;
$$;

commit;
