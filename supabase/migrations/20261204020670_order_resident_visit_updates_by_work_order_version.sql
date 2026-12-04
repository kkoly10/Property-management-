begin;

create or replace function public.get_resident_work_order_visit_update(p_request_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'action',e.action,'recordedAt',e.created_at,'scheduledStart',e.scheduled_start,'scheduledEnd',e.scheduled_end
  )
  from public.maintenance_requests mr
  join public.work_orders w on w.organization_id=mr.organization_id and w.maintenance_request_id=mr.id
  join lateral (
    select latest.action,latest.created_at,latest.scheduled_start,latest.scheduled_end
    from private.work_order_visit_events latest
    where latest.organization_id=w.organization_id and latest.work_order_id=w.id
    order by latest.work_order_version desc limit 1
  ) e on true
  where mr.id=p_request_id and mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id)
  order by e.created_at desc,w.created_at desc,w.id desc limit 1
$$;

commit;
