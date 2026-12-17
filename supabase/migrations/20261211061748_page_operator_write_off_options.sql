begin;

create function public.get_operator_write_off_options(
  p_organization_id uuid,p_tenancy_id uuid,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_WRITE_OFF_PAGE_LIMIT';
  end if;

  return (
    with eligible as materialized (
      select t.id,p.name as property_name,u.unit_code,h.display_name as household_name,t.status,
        r.currency_code,r.id as receivable_id,r.accounting_book_id
      from public.tenancies t
      join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
      join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id
      join public.households h on h.organization_id=t.organization_id and h.id=t.household_id
      join public.receivable_accounts r on r.organization_id=t.organization_id and r.id=t.receivable_account_id and r.status='active'
      join public.accounting_books b on b.organization_id=r.organization_id and b.id=r.accounting_book_id and b.status='open'
      where t.organization_id=p_organization_id and (p_tenancy_id is null or t.id=p_tenancy_id)
        and t.status in ('active','notice_given','move_out_in_progress','closed')
        and private.has_property_access(t.property_id,'finance.manage')
        and exists(select 1 from public.charges c where c.organization_id=t.organization_id and c.tenancy_id=t.id
          and c.receivable_account_id=r.id and c.accounting_book_id=r.accounting_book_id and c.currency_code=r.currency_code
          and c.status in ('open','partially_paid'))
    ), tenancy_cursor as (
      select property_name,unit_code,id from eligible where p_tenancy_id is null and id=p_after_id
    ), tenancy_candidates as materialized (
      select e.* from eligible e where p_tenancy_id is null and (p_after_id is null or exists(
        select 1 from tenancy_cursor c where (e.property_name,e.unit_code,e.id)>(c.property_name,c.unit_code,c.id)
      )) order by e.property_name,e.unit_code,e.id limit p_limit+1
    ), tenancy_page as materialized (
      select * from tenancy_candidates order by property_name,unit_code,id limit p_limit
    ), charges as not materialized (
      select c.id,c.description,c.due_date,c.created_at,c.amount_minor
      from public.charges c join eligible e on p_tenancy_id=e.id and c.tenancy_id=e.id
        and c.receivable_account_id=e.receivable_id and c.accounting_book_id=e.accounting_book_id and c.currency_code=e.currency_code
      where c.organization_id=p_organization_id and c.status in ('open','partially_paid')
    ), charge_cursor as (
      select due_date,created_at,id from charges where id=p_after_id
    ), charge_candidates as materialized (
      select c.* from charges c where p_after_id is null or exists(
        select 1 from charge_cursor a where (c.due_date,c.created_at,c.id)>(a.due_date,a.created_at,a.id)
      ) order by c.due_date,c.created_at,c.id limit p_limit+1
    ), charge_page as materialized (
      select * from charge_candidates order by due_date,created_at,id limit p_limit
    )
    select jsonb_build_object(
      'tenancies',coalesce((select jsonb_agg(jsonb_build_object('tenancyId',e.id,'propertyName',e.property_name,
        'unitCode',e.unit_code,'householdName',e.household_name,'tenancyStatus',e.status,'currencyCode',e.currency_code)
        order by e.property_name,e.unit_code,e.id) from tenancy_page e),'[]'::jsonb),
      'selected',(select jsonb_build_object('tenancyId',e.id,'propertyName',e.property_name,'unitCode',e.unit_code,
        'householdName',e.household_name,'tenancyStatus',e.status,'currencyCode',e.currency_code)
        from eligible e where e.id=p_tenancy_id),
      'charges',coalesce((select jsonb_agg(jsonb_build_object('chargeId',c.id,'description',c.description,'dueDate',c.due_date,
        'remainingMinor',greatest(c.amount_minor-coalesce((select sum(a.amount_minor) from public.payment_allocations a
          where a.organization_id=p_organization_id and a.charge_id=c.id and a.reversed_at is null),0)
          -private.reserved_rent_minor(p_organization_id,c.id),0)) order by c.due_date,c.created_at,c.id)
        from charge_page c),'[]'::jsonb),
      'total',case when p_tenancy_id is null then (select count(*) from eligible) else (select count(*) from charges) end,
      'nextId',case when p_tenancy_id is null and (select count(*) from tenancy_candidates)>p_limit
        then (select id from tenancy_page order by property_name desc,unit_code desc,id desc limit 1)
        when p_tenancy_id is not null and (select count(*) from charge_candidates)>p_limit
        then (select id from charge_page order by due_date desc,created_at desc,id desc limit 1) end,
      'unavailable',(p_tenancy_id is not null and not exists(select 1 from eligible)) or
        (p_after_id is not null and not exists(select 1 from tenancy_cursor) and not exists(select 1 from charge_cursor))
    )
  );
end;
$$;

revoke all on function public.get_operator_write_off_options(uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_write_off_options(uuid,uuid,uuid,integer) to authenticated;

commit;
