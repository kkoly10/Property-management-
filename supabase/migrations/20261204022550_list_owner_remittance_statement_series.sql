begin;

create index owner_statement_remittance_series_page_idx
  on reporting.owner_statement_snapshots(organization_id,owner_entity_id,property_id,accounting_book_id,
    period_end desc,period_start desc,statement_series_id desc);

create function public.get_operator_owner_remittance_statement_series(
  p_organization_id uuid,p_owner_entity_id uuid,p_property_id uuid,p_accounting_book_id uuid,
  p_selected_id uuid,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_cursor reporting.owner_statement_snapshots%rowtype;
  v_owner_payable bigint;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_OWNER_REMITTANCE_SERIES_PAGE';
  end if;
  if not private.has_property_access(p_property_id,'owner.manage')
     or not private.has_property_access(p_property_id,'finance.manage')
     or not exists (
       select 1 from public.ownership_interests i
       join public.owner_entities o on o.organization_id=i.organization_id and o.id=i.owner_entity_id and o.status='active'
       join public.properties p on p.organization_id=i.organization_id and p.id=i.property_id
       where i.organization_id=p_organization_id and i.owner_entity_id=p_owner_entity_id
         and i.property_id=p_property_id and p.accounting_book_id=p_accounting_book_id
     )
     or not (
       private.has_plan_entitlement(p_organization_id,'portal.owner.standard',true)
       or exists(select 1 from public.organizations o where o.id=p_organization_id and o.status<>'suspended')
     ) then
    return jsonb_build_object('items','[]'::jsonb,'nextId',null,'selected',null);
  end if;

  -- A cursor identifies the series position even if its statement was corrected or paid.
  if p_after_id is not null then
    select * into v_cursor from reporting.owner_statement_snapshots s
    where s.id=p_after_id and s.organization_id=p_organization_id and s.owner_entity_id=p_owner_entity_id
      and s.property_id=p_property_id and s.accounting_book_id=p_accounting_book_id;
    if not found then raise exception using errcode='22023',message='INVALID_OWNER_REMITTANCE_SERIES_CURSOR'; end if;
  end if;
  v_owner_payable:=greatest(private.owner_payable_balance(p_organization_id,p_accounting_book_id,p_owner_entity_id,p_property_id),0);

  return (
    with current_series as not materialized (
      select s.id as "statementSnapshotId",s.statement_series_id as "statementSeriesId",s.period_start as "periodStart",
        s.period_end as "periodEnd",s.version_number as "versionNumber",s.net_owner_position_minor as "netOwnerPositionMinor",
        paid.amount as "remittedMinor",least(greatest(s.net_owner_position_minor-paid.amount,0),v_owner_payable) as "availableToRemitMinor",
        s.finalized_at as "finalizedAt"
      from reporting.owner_statement_snapshots s
      cross join lateral (
        select coalesce(sum(r.amount_minor),0)::bigint as amount from public.owner_remittance_records r
        join reporting.owner_statement_snapshots linked on linked.id=r.statement_snapshot_id and linked.organization_id=r.organization_id
        where r.organization_id=p_organization_id and linked.statement_series_id=s.statement_series_id
          and linked.accounting_book_id=p_accounting_book_id and linked.property_id=p_property_id
          and linked.owner_entity_id=p_owner_entity_id
      ) paid
      where s.organization_id=p_organization_id and s.owner_entity_id=p_owner_entity_id
        and s.property_id=p_property_id and s.accounting_book_id=p_accounting_book_id
        and not exists (select 1 from reporting.owner_statement_snapshots newer
          where newer.statement_series_id=s.statement_series_id and newer.version_number>s.version_number
            and newer.organization_id=s.organization_id and newer.owner_entity_id=s.owner_entity_id
            and newer.property_id=s.property_id and newer.accounting_book_id=s.accounting_book_id)
    ), matching as materialized (
      select * from current_series s where s."availableToRemitMinor">0 and (
        p_after_id is null or (s."periodEnd",s."periodStart",s."statementSeriesId")<
          (v_cursor.period_end,v_cursor.period_start,v_cursor.statement_series_id)
      )
      order by s."periodEnd" desc,s."periodStart" desc,s."statementSeriesId" desc limit p_limit+1
    ), page as (
      select * from matching order by "periodEnd" desc,"periodStart" desc,"statementSeriesId" desc limit p_limit
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(to_jsonb(p) order by p."periodEnd" desc,p."periodStart" desc,p."statementSeriesId" desc) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit then
        (select p."statementSnapshotId" from page p order by p."periodEnd",p."periodStart",p."statementSeriesId" limit 1) end,
      'selected',(select to_jsonb(s) from current_series s where s."statementSnapshotId"=p_selected_id)
    )
  );
end;
$$;
revoke all on function public.get_operator_owner_remittance_statement_series(uuid,uuid,uuid,uuid,uuid,uuid,integer)
  from public,anon,service_role;
grant execute on function public.get_operator_owner_remittance_statement_series(uuid,uuid,uuid,uuid,uuid,uuid,integer)
  to authenticated;

commit;
