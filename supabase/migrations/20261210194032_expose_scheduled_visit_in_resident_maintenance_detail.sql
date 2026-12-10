begin;

-- The exact resident read keeps the current schedule and recorded update in one snapshot.
create or replace function public.get_resident_maintenance_detail(p_request_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with scoped_request as (
    select mr.id,mr.organization_id,mr.status
    from public.maintenance_requests mr
    where mr.id=p_request_id and mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id)
  ), current_work_order as (
    select w.status,w.scheduled_start,w.scheduled_end
    from scoped_request mr
    join public.work_orders w on w.organization_id=mr.organization_id and w.maintenance_request_id=mr.id
    where mr.status='scheduled' and w.status<>'canceled'
    order by w.created_at desc,w.id desc limit 1
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_build_array(private.resident_maintenance_item(id)) from scoped_request),'[]'::jsonb),
    'scheduledVisit',(
      select jsonb_build_object('start',w.scheduled_start,'end',w.scheduled_end)
      from current_work_order w
      where w.status='scheduled' and w.scheduled_end>w.scheduled_start
    ),
    'latestVisitUpdate',(select public.get_resident_work_order_visit_update(id) from scoped_request)
  )
$$;

commit;
