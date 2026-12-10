begin;

create function private.workspace_unresolved_deposit_tenancies(p_organization_id uuid)
returns table (tenancy_id uuid,held_funds boolean,receipt_shortfall boolean)
language sql stable set search_path='' as $$
  with obligations as (
    select distinct on (e.tenancy_id) e.tenancy_id,e.amount_minor
    from private.tenancy_deposit_entries e
    where e.organization_id=p_organization_id and e.kind='obligation'
    order by e.tenancy_id,e.version desc
  ), balances as (
    select e.tenancy_id,
      coalesce(sum(e.amount_minor) filter (where e.kind='receipt'),0) as received,
      coalesce(sum(e.amount_minor) filter (where e.kind in ('refund','deduction','other')),0) as disposed
    from private.tenancy_deposit_entries e
    where e.organization_id=p_organization_id and e.kind<>'correction'
      and not exists (
        select 1 from private.tenancy_deposit_entries c
        where c.organization_id=e.organization_id and c.tenancy_id=e.tenancy_id
          and c.kind='correction' and c.target_id=e.id
      )
    group by e.tenancy_id
  )
  select b.tenancy_id,b.received>b.disposed,coalesce(o.amount_minor,0)>b.received
  from balances b left join obligations o on o.tenancy_id=b.tenancy_id
  where b.received>b.disposed or coalesce(o.amount_minor,0)>b.received
$$;
revoke all on function private.workspace_unresolved_deposit_tenancies(uuid) from public,anon,authenticated,service_role;

-- Replace only the calculation. Keep the existing public RPC, grants and
-- the other readiness checks built by earlier forward migrations.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_start text:=E'\n  with obligations as (\n';
  v_end text:=E'\n  return jsonb_build_object(\n';
  v_prior text;
begin
  if length(v_definition)-length(replace(v_definition,v_start,''))<>length(v_start)
    or length(v_definition)-length(replace(v_definition,v_end,''))<>length(v_end) then
    raise exception 'Deposit readiness calculation does not match the canonical projection';
  end if;
  v_prior:=split_part(split_part(v_definition,v_start,2),v_end,1);
  if v_prior not like '%select count(*) into v_deposit_tenancies%where b.received>b.disposed or coalesce(o.amount_minor,0)>b.received;%' then
    raise exception 'Deposit readiness calculation does not match the canonical predicate';
  end if;
  execute replace(v_definition,v_start||v_prior||v_end,
    E'\n  select count(*) into v_deposit_tenancies\n    from private.workspace_unresolved_deposit_tenancies(p_organization_id);\n'||v_end);
end;
$migration$;

create function public.get_workspace_closure_deposit_blockers(
  p_organization_id uuid,p_after_tenancy_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_CLOSURE_DEPOSIT_PAGE';
  end if;
  if p_after_tenancy_id is not null and not exists (
    select 1 from public.tenancies t where t.organization_id=p_organization_id and t.id=p_after_tenancy_id
      and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'))
      and (private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage'))
  ) then raise exception using errcode='22023',message='CLOSURE_DEPOSIT_CURSOR_UNAVAILABLE'; end if;

  return (
    with candidates as materialized (
      select t.id,t.status,p.name,u.unit_code,b.held_funds,b.receipt_shortfall
      from private.workspace_unresolved_deposit_tenancies(p_organization_id) b
      join public.tenancies t on t.organization_id=p_organization_id and t.id=b.tenancy_id
      join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
      join public.units u on u.organization_id=t.organization_id and u.property_id=p.id and u.id=t.unit_id
      where (p_after_tenancy_id is null or t.id>p_after_tenancy_id)
        and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'))
        and (private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage'))
      order by t.id limit p_limit+1
    ), page as (
      select * from candidates order by id limit p_limit
    )
    select jsonb_build_object(
      'organizationId',p_organization_id,
      'items',coalesce((select jsonb_agg(jsonb_build_object('tenancyId',id,'tenancyStatus',status,
        'propertyName',name,'unitCode',unit_code,'heldFunds',held_funds,'receiptShortfall',receipt_shortfall) order by id) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>p_limit then (select id from page order by id desc limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_workspace_closure_deposit_blockers(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_closure_deposit_blockers(uuid,uuid,integer) to authenticated;

commit;
