begin;

create function public.get_first_property_ownership_setup(p_organization_id uuid,p_property_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_setup jsonb;
begin
  -- Preserve an established organization context and make an ineligible lookup a quiet no-result.
  if p_organization_id is null
     or (private.active_organization_id() is not null and private.active_organization_id()<>p_organization_id)
     or not private.has_active_organization_membership(p_organization_id) then
    return null;
  end if;
  perform private.enter_organization_context(p_organization_id);

  if not private.has_unscoped_org_permission(p_organization_id,'owner.manage')
     or not private.has_plan_entitlement(p_organization_id,'portal.owner.standard',false)
     or not exists (
       select 1 from public.organizations o
       join private.workspace_work_admission a on a.organization_id=o.id and a.allows_new_work
       where o.id=p_organization_id and o.customer_path='property_manager' and o.status in ('trial','active')
     ) then
    return null;
  end if;

  -- Count eligible properties before looking at holdings. One uncovered property in a larger
  -- portfolio is still an ambiguous implicit choice.
  with eligible as materialized (
    select p.id,p.name from public.properties p
    where p.organization_id=p_organization_id and p.archived_at is null and p.status<>'archived'
      and (p_property_id is null or p.id=p_property_id)
      and private.has_property_access(p.id,'owner.manage')
    limit 2
  )
  select jsonb_build_object('organizationId',p_organization_id,'propertyId',p.id,'propertyName',p.name)
    into v_setup
    from eligible p
    where (select count(*) from eligible)=1
      and not exists (
        select 1 from public.ownership_interests i
        where i.organization_id=p_organization_id and i.property_id=p.id
      );
  return v_setup;
end;
$$;

revoke all on function public.get_first_property_ownership_setup(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_first_property_ownership_setup(uuid,uuid) to authenticated;

commit;
