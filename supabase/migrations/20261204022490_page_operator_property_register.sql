begin;

create index operator_property_register_page_idx on public.properties(organization_id,name,id);

create function public.get_operator_property_register_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('all','active','archived')
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_PROPERTY_REGISTER_REQUEST';
  end if;

  return (
    with scoped as materialized (
      select p.id,p.name,p.status,p.accounting_book_id,p.locality,p.subdivision_code,p.country_code
      from public.properties p
      where p.organization_id=p_organization_id and (
        private.has_property_access(p.id,'property.read') or private.has_property_access(p.id,'property.manage')
      )
    ), matching as (
      select * from scoped where p_view='all' or status::text=p_view
    ), anchor as (
      select id,name from matching where id=p_after_id
    ), page_candidates as (
      select * from matching
      where p_after_id is null or (name,id)>(select name,id from anchor)
      order by name,id limit p_limit+1
    ), page as (
      select * from page_candidates order by name,id limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object('all',count(*),'active',count(*) filter (where status='active'),
          'archived',count(*) filter (where status='archived')) from scoped),
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'name',p.name,'status',p.status,'locality',p.locality,'subdivisionCode',p.subdivision_code,
        'countryCode',p.country_code,'bookName',coalesce(b.name,'Accounting book'),
        'currencyCode',coalesce(b.functional_currency_code::text,'—'),'unitCount',u.unit_count
      ) order by p.name,p.id)
      from page p
      left join public.accounting_books b on b.organization_id=p_organization_id and b.id=p.accounting_book_id
        and private.is_active_org_member(b.organization_id)
      cross join lateral (
        select count(*) as unit_count from public.units u
        where u.organization_id=p_organization_id and u.property_id=p.id and u.operational_status<>'retired'
      ) u),'[]'::jsonb),
      'nextId',case when (select count(*) from page_candidates)>p_limit
        then (select id from page order by name desc,id desc limit 1) end,
      'invalidCursor',p_after_id is not null and not exists(select 1 from anchor)
    )
  );
end;
$$;

revoke all on function public.get_operator_property_register_page(uuid,text,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_property_register_page(uuid,text,uuid,integer) to authenticated;

commit;
