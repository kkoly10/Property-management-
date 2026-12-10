begin;

create function public.get_operator_finalized_owner_statement_page(
  p_organization_id uuid,p_owner_entity_id uuid,p_property_id uuid,p_accounting_book_id uuid,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_cursor reporting.owner_statement_snapshots%rowtype;
  v_owner_name text;
  v_property_name text;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_FINALIZED_OWNER_STATEMENT_PAGE';
  end if;
  if not private.has_property_access(p_property_id,'owner.manage')
     or not private.has_property_access(p_property_id,'finance.manage')
     or not (
       private.has_plan_entitlement(p_organization_id,'portal.owner.standard',true)
       or exists(select 1 from public.organizations o where o.id=p_organization_id and o.status<>'suspended')
     ) then
    return null;
  end if;

  select o.display_name,p.name into v_owner_name,v_property_name
  from public.owner_entities o join public.properties p on p.organization_id=o.organization_id
  where o.organization_id=p_organization_id and o.id=p_owner_entity_id and o.status='active'
    and p.id=p_property_id and p.accounting_book_id=p_accounting_book_id and exists (
      select 1 from public.ownership_interests i where i.organization_id=o.organization_id and i.owner_entity_id=o.id and i.property_id=p.id
    );
  if not found then return null; end if;

  if p_after_id is not null then
    select * into v_cursor from reporting.owner_statement_snapshots s
    where s.id=p_after_id and s.organization_id=p_organization_id and s.owner_entity_id=p_owner_entity_id
      and s.property_id=p_property_id and s.accounting_book_id=p_accounting_book_id;
    if not found then raise exception using errcode='22023',message='INVALID_FINALIZED_OWNER_STATEMENT_CURSOR'; end if;
  end if;

  return (
    with matching as materialized (
      select s.id,s.period_start,s.period_end,s.statement_series_id,s.version_number,s.currency_code,s.net_owner_position_minor
      from reporting.owner_statement_snapshots s
      where s.organization_id=p_organization_id and s.owner_entity_id=p_owner_entity_id
        and s.property_id=p_property_id and s.accounting_book_id=p_accounting_book_id
        and (p_after_id is null or (s.period_end,s.period_start,s.statement_series_id,s.version_number)<
          (v_cursor.period_end,v_cursor.period_start,v_cursor.statement_series_id,v_cursor.version_number))
      order by s.period_end desc,s.period_start desc,s.statement_series_id desc,s.version_number desc limit p_limit+1
    ), page as (
      select * from matching order by period_end desc,period_start desc,statement_series_id desc,version_number desc limit p_limit
    )
    select jsonb_build_object(
      'ownerName',v_owner_name,'propertyName',v_property_name,
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'statementSnapshotId',p.id,'periodStart',p.period_start,'periodEnd',p.period_end,'versionNumber',p.version_number,
        'currencyCode',p.currency_code,'netOwnerPositionMinor',p.net_owner_position_minor,
        'superseded',exists (select 1 from reporting.owner_statement_snapshots newer
          where newer.organization_id=p_organization_id and newer.owner_entity_id=p_owner_entity_id
            and newer.property_id=p_property_id and newer.accounting_book_id=p_accounting_book_id
            and newer.statement_series_id=p.statement_series_id and newer.version_number>p.version_number)
      ) order by p.period_end desc,p.period_start desc,p.statement_series_id desc,p.version_number desc) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit then
        (select p.id from page p order by p.period_end,p.period_start,p.statement_series_id,p.version_number limit 1) end
    )
  );
end;
$$;

revoke all on function public.get_operator_finalized_owner_statement_page(uuid,uuid,uuid,uuid,uuid,integer)
  from public,anon,service_role;
grant execute on function public.get_operator_finalized_owner_statement_page(uuid,uuid,uuid,uuid,uuid,integer)
  to authenticated;

commit;
