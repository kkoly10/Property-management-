create function public.get_tenancy_move_in_history_page(
  p_organization_id uuid,p_tenancy_id uuid,p_before_version integer,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if not exists (
    select 1 from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id
      and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'))
  ) then raise exception using errcode='P0002',message='MOVE_IN_TENANCY_NOT_FOUND'; end if;

  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_MOVE_IN_HISTORY_LIMIT';
  end if;
  if p_before_version is not null and (p_before_version<=0 or not exists (
    select 1 from private.tenancy_move_in_events e where e.tenancy_id=p_tenancy_id and e.version=p_before_version
  )) then raise exception using errcode='22023',message='INVALID_MOVE_IN_HISTORY_CURSOR'; end if;

  return (
    with candidates as (
      select e.action,e.event_on,e.version from private.tenancy_move_in_events e
      where e.tenancy_id=p_tenancy_id and (p_before_version is null or e.version<p_before_version)
      order by e.version desc limit p_limit+1
    ), page as (
      select * from candidates order by version desc limit p_limit
    )
    select jsonb_build_object('tenancyId',p_tenancy_id,
      'events',coalesce((select jsonb_agg(jsonb_build_object('action',action,'date',event_on,'version',version)
        order by version desc) from page),'[]'::jsonb),
      'nextBeforeVersion',case when (select count(*) from candidates)>p_limit then (select min(version) from page) end)
  );
end;
$$;

revoke all on function public.get_tenancy_move_in_history_page(uuid,uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_tenancy_move_in_history_page(uuid,uuid,integer,integer) to authenticated;
