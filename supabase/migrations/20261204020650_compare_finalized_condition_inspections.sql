begin;

create index finalized_inspection_observation_history
  on private.tenancy_condition_inspections(organization_id,tenancy_id,observed_on desc,finalized_at desc,id desc)
  where finalized_at is not null;

create function public.get_previous_finalized_condition_inspection(
  p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_previous_id uuid;
begin
  perform private.enter_organization_context(p_organization_id);
  select prior.id into v_previous_id
  from private.tenancy_condition_inspections current_report
  join public.tenancies t on t.organization_id=current_report.organization_id and t.id=current_report.tenancy_id
  cross join lateral (
    select i.id from private.tenancy_condition_inspections i
    where i.organization_id=current_report.organization_id and i.tenancy_id=current_report.tenancy_id
      and i.finalized_at is not null
      and (i.observed_on,i.finalized_at,i.id)<(current_report.observed_on,current_report.finalized_at,current_report.id)
    order by i.observed_on desc,i.finalized_at desc,i.id desc limit 1
  ) prior
  where current_report.organization_id=p_organization_id and current_report.tenancy_id=p_tenancy_id
    and current_report.id=p_inspection_id and current_report.finalized_at is not null
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
  if v_previous_id is null then return null; end if;
  return public.get_tenancy_condition_inspection(p_organization_id,p_tenancy_id,v_previous_id);
end;
$$;
revoke all on function public.get_previous_finalized_condition_inspection(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.get_previous_finalized_condition_inspection(uuid,uuid,uuid) to authenticated;

commit;
