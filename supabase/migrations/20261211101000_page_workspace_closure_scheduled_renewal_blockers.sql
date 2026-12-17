begin;

create index tenancy_renewal_closure_scheduled_page_idx
  on private.tenancy_renewals(organization_id,start_on,id) where state='scheduled';

create function private.workspace_scheduled_tenancy_renewals(p_organization_id uuid)
returns table (renewal_id uuid,tenancy_id uuid,start_on date,end_on date)
language sql stable set search_path='' as $$
  select r.id,r.tenancy_id,r.start_on,r.end_on
  from private.tenancy_renewals r
  where r.organization_id=p_organization_id and r.state='scheduled'
$$;
revoke all on function private.workspace_scheduled_tenancy_renewals(uuid) from public,anon,authenticated,service_role;

-- Keep the original workspace-wide count and pause decision.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_prior constant text:=$source$'scheduledRenewals',(select count(*) from private.tenancy_renewals r
        where r.organization_id=p_organization_id and r.state='scheduled')$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Renewal readiness calculation does not match the canonical predicate';
  end if;
  execute replace(v_definition,v_prior,
    $source$'scheduledRenewals',(select count(*) from private.workspace_scheduled_tenancy_renewals(p_organization_id))$source$);
end;
$migration$;

create function public.get_workspace_closure_scheduled_renewal_blockers(
  p_organization_id uuid,p_after_renewal_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_page jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_CLOSURE_RENEWAL_PAGE';
  end if;

  with scoped as materialized (
    select r.renewal_id,r.tenancy_id,r.start_on,r.end_on,p.name as property_name,u.unit_code
    from private.workspace_scheduled_tenancy_renewals(p_organization_id) r
    join public.tenancies t on t.organization_id=p_organization_id and t.id=r.tenancy_id
    join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    join public.units u on u.organization_id=t.organization_id and u.property_id=t.property_id and u.id=t.unit_id
    where private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage')
  ), anchor as materialized (
    select s.renewal_id,s.start_on from scoped s where s.renewal_id=p_after_renewal_id
  ), candidates as materialized (
    select s.* from scoped s where p_after_renewal_id is null or exists (
      select 1 from anchor a where (s.start_on,s.renewal_id)>(a.start_on,a.renewal_id)
    )
    order by s.start_on,s.renewal_id limit p_limit+1
  ), page as (
    select * from candidates order by start_on,renewal_id limit p_limit
  )
  select jsonb_build_object('organizationId',p_organization_id,'total',(select count(*) from scoped),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'renewalId',renewal_id,'tenancyId',tenancy_id,'propertyName',property_name,'unitCode',unit_code,
      'startOn',start_on,'endOn',end_on) order by start_on,renewal_id) from page),'[]'::jsonb),
    'nextId',case when (select count(*) from candidates)>p_limit
      then (select renewal_id from page order by start_on desc,renewal_id desc limit 1) end)
  into v_page
  where p_after_renewal_id is null or exists(select 1 from anchor);

  if v_page is null then
    raise exception using errcode='22023',message='CLOSURE_RENEWAL_CURSOR_UNAVAILABLE';
  end if;
  return v_page;
end;
$$;
revoke all on function public.get_workspace_closure_scheduled_renewal_blockers(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_closure_scheduled_renewal_blockers(uuid,uuid,integer) to authenticated;

commit;
