begin;

-- Rent roll and receivable aging: the two reports every landlord and manager asks for first.
-- Read-only. One row per unit the caller can see the money for (vacant units included, retired and
-- archived units only while they still hold a current tenancy), plus every past tenancy that still
-- owes money or holds a credit, so former residents' balances show up in aging.
--
-- Money comes from the same places the tenancy ledger page reads it:
--   balanceMinor   the tenancy's 1100 receivable legs (what the ledger says is owed);
--   aging buckets  open and partly paid charges, less live payment allocations, by days past the due
--                  date in the property's own time zone (not yet due / 1-30 / 31-60 / 61-90 / 90+);
--   creditMinor    resident cash held unapplied (2010) from the tenancy's payments;
--   depositHeld    receipts less refunds and deductions in the deposit register, corrections excluded.
create function public.get_operator_rent_roll(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_rows bigint;
begin
  if auth.uid() is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if not (private.has_org_permission(p_organization_id,'finance.read')
    or private.has_org_permission(p_organization_id,'finance.manage')) then
    raise exception using errcode='42501',message='FINANCE_SCOPE_DENIED';
  end if;

  select count(*) into v_rows from public.units u
  where u.organization_id=p_organization_id
    and (private.has_property_access(u.property_id,'finance.read') or private.has_property_access(u.property_id,'finance.manage'));
  if v_rows>5000 then raise exception using errcode='54000',message='REPORT_TOO_LARGE'; end if;

  return (
    with visible_properties as (
      select p.id,p.name,p.time_zone,(now() at time zone p.time_zone)::date as local_today
      from public.properties p
      where p.organization_id=p_organization_id
        and (private.has_property_access(p.id,'finance.read') or private.has_property_access(p.id,'finance.manage'))
    ), reported_tenancies as (
      select t.*,vp.local_today,
        t.status in ('scheduled','active','notice_given','move_out_in_progress') as current_tenancy
      from public.tenancies t join visible_properties vp on vp.id=t.property_id
      where t.organization_id=p_organization_id
    ), open_charges as (
      select c.tenancy_id,
        greatest(c.amount_minor-coalesce((select sum(a.amount_minor) from public.payment_allocations a
          where a.organization_id=c.organization_id and a.charge_id=c.id and a.reversed_at is null),0),0) as remaining_minor,
        rt.local_today-c.due_date as days_late
      from public.charges c join reported_tenancies rt on rt.id=c.tenancy_id
      where c.organization_id=p_organization_id and c.status in ('open','partially_paid')
    ), aging as (
      select o.tenancy_id,
        coalesce(sum(o.remaining_minor) filter (where o.days_late<=0),0) as not_due,
        coalesce(sum(o.remaining_minor) filter (where o.days_late between 1 and 30),0) as d30,
        coalesce(sum(o.remaining_minor) filter (where o.days_late between 31 and 60),0) as d60,
        coalesce(sum(o.remaining_minor) filter (where o.days_late between 61 and 90),0) as d90,
        coalesce(sum(o.remaining_minor) filter (where o.days_late>90),0) as over90,
        max(o.days_late) filter (where o.remaining_minor>0) as oldest_days_late
      from open_charges o group by o.tenancy_id
    ), balances as (
      select rt.id as tenancy_id,coalesce(sum(e.debit_minor-e.credit_minor),0) as balance_minor
      from reported_tenancies rt
      join public.journal_entries e on e.organization_id=p_organization_id
        and e.receivable_account_id=rt.receivable_account_id and e.tenancy_id=rt.id
      join public.ledger_accounts a on a.id=e.ledger_account_id and a.account_code='1100'
      group by rt.id
    ), credits as (
      select p.tenancy_id,coalesce(sum(e.credit_minor-e.debit_minor),0) as credit_minor
      from public.payments p
      join reported_tenancies rt on rt.id=p.tenancy_id
      join public.journal_transactions j on j.organization_id=p_organization_id and j.unapplied_payment_id=p.id
      join public.journal_entries e on e.organization_id=j.organization_id and e.journal_transaction_id=j.id
      join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
        and a.accounting_book_id=e.accounting_book_id and a.account_code='2010'
      where p.organization_id=p_organization_id
      group by p.tenancy_id
    ), deposit_entries as (
      select d.*,exists(select 1 from private.tenancy_deposit_entries x where x.target_id=d.id and x.kind='correction') as corrected
      from private.tenancy_deposit_entries d join reported_tenancies rt on rt.id=d.tenancy_id
      where d.organization_id=p_organization_id
    ), deposits as (
      select d.tenancy_id,
        coalesce(sum(d.amount_minor) filter (where d.kind='receipt' and not d.corrected),0)
          -coalesce(sum(d.amount_minor) filter (where d.kind in ('refund','deduction','other') and not d.corrected),0) as held_minor
      from deposit_entries d group by d.tenancy_id
    ), rents as (
      select distinct on (s.tenancy_id) s.tenancy_id,s.amount_minor,s.cadence
      from public.charge_schedules s join reported_tenancies rt on rt.id=s.tenancy_id
      where s.organization_id=p_organization_id and s.charge_type='rent' and s.status='active'
      order by s.tenancy_id,(s.starts_on<=rt.local_today) desc,
        case when s.starts_on<=rt.local_today then s.starts_on end desc nulls last,s.starts_on,s.id
    ), tenancy_rows as (
      select rt.id,rt.unit_id,rt.property_id,rt.current_tenancy,rt.possession_end,
        coalesce(b.balance_minor,0) as balance_minor,coalesce(cr.credit_minor,0) as credit_minor,
        jsonb_build_object(
          'tenancyId',rt.id,'status',rt.status,'householdName',h.display_name,
          'moveInDate',rt.possession_start,'moveOutDate',rt.possession_end,
          'leaseStartDate',l.start_date,'leaseEndDate',l.end_date,'monthToMonth',l.end_date is null,
          'currencyCode',ra.currency_code,'rentMinor',r.amount_minor,'rentCadence',r.cadence,
          'depositHeldMinor',coalesce(dp.held_minor,0),'balanceMinor',coalesce(b.balance_minor,0),
          'creditMinor',coalesce(cr.credit_minor,0),
          'aging',jsonb_build_object('notDueMinor',coalesce(ag.not_due,0),'days1To30Minor',coalesce(ag.d30,0),
            'days31To60Minor',coalesce(ag.d60,0),'days61To90Minor',coalesce(ag.d90,0),'over90Minor',coalesce(ag.over90,0)),
          'oldestDaysLate',ag.oldest_days_late) as tenancy_json
      from reported_tenancies rt
      join public.households h on h.organization_id=p_organization_id and h.id=rt.household_id
      join public.leases l on l.organization_id=p_organization_id and l.id=rt.lease_id
      join public.receivable_accounts ra on ra.organization_id=p_organization_id and ra.id=rt.receivable_account_id
      left join rents r on r.tenancy_id=rt.id
      left join deposits dp on dp.tenancy_id=rt.id
      left join balances b on b.tenancy_id=rt.id
      left join credits cr on cr.tenancy_id=rt.id
      left join aging ag on ag.tenancy_id=rt.id
    )
    select jsonb_build_object(
      'organizationId',p_organization_id,
      'generatedAt',now(),
      'units',coalesce((select jsonb_agg(jsonb_build_object(
          'propertyId',vp.id,'propertyName',vp.name,'asOf',vp.local_today,
          'unitId',u.id,'unitCode',u.unit_code,'unitStatus',u.operational_status,
          'bedrooms',u.bedrooms,'bathrooms',u.bathrooms,'squareFeet',u.square_feet,
          'tenancy',tr.tenancy_json
        ) order by vp.name,vp.id,u.unit_code,u.id)
        from public.units u
        join visible_properties vp on vp.id=u.property_id
        left join tenancy_rows tr on tr.unit_id=u.id and tr.current_tenancy
        where u.organization_id=p_organization_id
          and ((u.archived_at is null and u.operational_status<>'retired') or tr.id is not null)),'[]'::jsonb),
      'formerTenancies',coalesce((select jsonb_agg(jsonb_build_object(
          'propertyId',vp.id,'propertyName',vp.name,'asOf',vp.local_today,'unitId',u.id,'unitCode',u.unit_code,
          'tenancy',tr.tenancy_json
        ) order by vp.name,vp.id,u.unit_code,tr.possession_end desc nulls last,tr.id)
        from tenancy_rows tr
        join public.units u on u.organization_id=p_organization_id and u.id=tr.unit_id
        join visible_properties vp on vp.id=tr.property_id
        where not tr.current_tenancy and (tr.balance_minor<>0 or tr.credit_minor<>0)),'[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.get_operator_rent_roll(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_rent_roll(uuid) to authenticated;

commit;
