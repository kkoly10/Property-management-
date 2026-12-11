begin;

create function public.get_operator_receivable_page(
  p_organization_id uuid,p_property_id uuid,p_after_id uuid,p_tenancy_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 or (p_after_id is not null and p_tenancy_id is not null) then
    raise exception using errcode='22023',message='INVALID_RECEIVABLE_PAGE_REQUEST';
  end if;

  return (
    with allowed_properties as materialized (
      select p.id,p.name from public.properties p where p.organization_id=p_organization_id
        and (private.has_property_access(p.id,'finance.read') or private.has_property_access(p.id,'finance.manage'))
    ), signed as materialized (
      select t.id,t.property_id,t.status,p.name as property_name,u.unit_code,l.currency_code,
        coalesce((select sum(e.debit_minor-e.credit_minor)
          from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
          where e.organization_id=t.organization_id and e.receivable_account_id=t.receivable_account_id
            and e.tenancy_id=t.id and a.account_code='1100'),0) as balance_minor
      from public.tenancies t join allowed_properties p on p.id=t.property_id
      join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id
      join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      where t.organization_id=p_organization_id and t.status in ('scheduled','active','notice_given','move_out_in_progress','closed')
    ), eligible as materialized (
      select s.* from signed s where s.status<>'closed' or s.balance_minor<>0 or exists(
        select 1 from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=s.id
          and c.status in ('open','partially_paid')
      )
    ), totals as (
      select currency_code,coalesce(sum(balance_minor) filter(where balance_minor>0),0) as outstanding,
        coalesce(sum(-balance_minor) filter(where balance_minor<0),0) as credit
      from eligible group by currency_code
    ), matching as materialized (
      select e.* from eligible e where (p_property_id is null or e.property_id=p_property_id)
        and (p_tenancy_id is null or e.id=p_tenancy_id)
    ), cursor_row as (
      select m.id,m.property_name,m.unit_code from matching m where m.id=p_after_id
    ), candidates as materialized (
      select m.* from matching m where p_after_id is null or exists (
        select 1 from cursor_row c where (m.property_name,m.unit_code,m.id)>(c.property_name,c.unit_code,c.id)
      )
      order by m.property_name,m.unit_code,m.id limit p_limit+1
    ), page as materialized (
      select * from candidates order by property_name,unit_code,id limit p_limit
    ), lines as (
      select coalesce(jsonb_agg(jsonb_build_object(
        'tenancyId',p.id,'tenancyStatus',p.status,'propertyName',p.property_name,'unitCode',p.unit_code,
        'currencyCode',p.currency_code,'balanceMinor',p.balance_minor,
        'nextDueDate',coalesce(open_charge.due_date,schedule.next_run_on),
        'nextDueAmountMinor',coalesce(open_charge.remaining_minor,schedule.amount_minor),
        'nextDueStatus',coalesce(open_charge.status::text,case when schedule.next_run_on is not null then 'scheduled' end)
      ) order by p.property_name,p.unit_code,p.id),'[]'::jsonb) as items
      from page p
      left join lateral (
        select c.due_date,c.status,c.amount_minor-coalesce((select sum(a.amount_minor) from public.payment_allocations a
          where a.organization_id=c.organization_id and a.charge_id=c.id and a.reversed_at is null),0) as remaining_minor
        from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=p.id
          and c.status in ('open','partially_paid') order by c.due_date,c.created_at,c.id limit 1
      ) open_charge on true
      left join lateral (
        select s.next_run_on,s.amount_minor from public.charge_schedules s
        where s.organization_id=p_organization_id and s.tenancy_id=p.id and s.status='active' and s.next_run_on is not null
        order by s.next_run_on,s.id limit 1
      ) schedule on true
    )
    select jsonb_build_object(
      'items',items,'total',(select count(*) from matching),
      'unavailable',(p_property_id is not null and not exists(select 1 from allowed_properties where id=p_property_id))
        or (p_after_id is not null and not exists(select 1 from cursor_row))
        or (p_tenancy_id is not null and not exists(select 1 from matching)),
      'nextId',case when (select count(*) from candidates)>p_limit then
        (select id from page order by property_name desc,unit_code desc,id desc limit 1) end,
      'totals',coalesce((select jsonb_agg(jsonb_build_object(
        'currencyCode',currency_code,'outstandingMinor',outstanding,'creditMinor',credit
      ) order by currency_code) from totals),'[]'::jsonb)
    ) from lines
  );
end;
$$;

revoke all on function public.get_operator_receivable_page(uuid,uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_receivable_page(uuid,uuid,uuid,uuid,integer) to authenticated;

commit;
