begin;

-- Residents see the property zone through the existing tenancy-scoped maintenance projection.
create or replace function private.resident_maintenance_item(p_request_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'maintenanceRequestId',mr.id,'publicReference',mr.public_reference,'propertyName',p.name,'unitCode',u.unit_code,
    'propertyTimeZone',p.time_zone,'category',mr.category,'title',mr.title,'description',mr.description,
    'priorityRequested',mr.priority_requested,
    'residentVisibleStatus',case mr.status
      when 'new' then 'submitted' when 'triaged' then 'reviewed' when 'scheduled' then 'scheduled'
      when 'in_progress' then 'being_repaired' when 'awaiting_approval' then 'waiting_for_confirmation'
      when 'completed' then 'completed' when 'closed' then case when exists (
        select 1 from private.maintenance_request_dispositions d
        where d.organization_id=mr.organization_id and d.request_id=mr.id
      ) then 'closed' else 'completed' end else 'canceled' end,
    'accessPermission',mr.access_permission,'preferredTimes',mr.preferred_times,'createdAt',mr.created_at,'closedAt',mr.closed_at,
    'evidenceCount',(select count(*) from private.maintenance_request_evidence e where e.maintenance_request_id=mr.id)
  )
  from public.maintenance_requests mr
  join public.properties p on p.organization_id=mr.organization_id and p.id=mr.property_id
  join public.units u on u.organization_id=mr.organization_id and u.property_id=mr.property_id and u.id=mr.unit_id
  where mr.id=p_request_id
$$;

-- Keep the original workspace reader on the same projection as paged and exact reads.
create or replace function public.get_resident_maintenance_workspace()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'tenancies',coalesce((
      select jsonb_agg(jsonb_build_object(
        'tenancyId',t.id,'organizationId',t.organization_id,'propertyName',p.name,'unitCode',u.unit_code
      ) order by p.name,u.unit_code)
      from public.tenancies t join public.properties p on p.id=t.property_id join public.units u on u.id=t.unit_id
      where t.status in ('scheduled','active','notice_given','move_out_in_progress') and private.is_resident_for_tenancy(t.id)
    ),'[]'::jsonb),
    'items',coalesce((
      select jsonb_agg(private.resident_maintenance_item(mr.id) order by mr.created_at desc)
      from public.maintenance_requests mr
      where mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id)
    ),'[]'::jsonb)
  )
$$;

commit;
