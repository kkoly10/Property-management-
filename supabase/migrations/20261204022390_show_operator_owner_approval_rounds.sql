begin;

create or replace function public.get_operator_work_order_approvals(
  p_organization_id uuid,p_work_order_id uuid,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_property_id uuid;
  v_requested_at timestamptz;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_APPROVAL_PAGE';
  end if;

  select w.property_id into v_property_id from public.work_orders w
  where w.id=p_work_order_id and w.organization_id=p_organization_id;
  if not found or not (private.has_property_access(v_property_id,'maintenance.manage')
    or private.has_property_access(v_property_id,'owner.manage')) then
    return jsonb_build_object('items','[]'::jsonb,'nextId',null);
  end if;
  if p_after_id is not null then
    select r.requested_at into v_requested_at from public.owner_approval_requests r
    where r.id=p_after_id and r.organization_id=p_organization_id and r.work_order_id=p_work_order_id;
    if not found then
      raise exception using errcode='22023',message='INVALID_APPROVAL_CURSOR';
    end if;
  end if;

  return (
    with target as (
      select w.id,w.owner_approval_round
      from public.work_orders w
      where w.id=p_work_order_id and w.organization_id=p_organization_id
        and (private.has_property_access(w.property_id,'maintenance.manage')
          or private.has_property_access(w.property_id,'owner.manage'))
    ), matching as (
      select r.id,r.requested_at,r.approval_round,t.owner_approval_round as latest_round
      from target t join public.owner_approval_requests r on r.work_order_id=t.id
      where r.organization_id=p_organization_id
        and (p_after_id is null or (r.requested_at,r.id)<(v_requested_at,p_after_id))
      order by r.requested_at desc,r.id desc
      limit p_limit+1
    ), page as (
      select * from matching order by requested_at desc,id desc limit p_limit
    ), latest_review as (
      select jsonb_build_object('round',t.owner_approval_round,
        'pending',count(*) filter (where r.status='pending'),
        'approved',count(*) filter (where r.status='approved'),
        'rejected',count(*) filter (where r.status='rejected'),
        'canceled',count(*) filter (where r.status='canceled'),
        'expired',count(*) filter (where r.status='expired')) as review
      from target t join public.owner_approval_requests r
        on r.work_order_id=t.id and r.approval_round=t.owner_approval_round
      where r.organization_id=p_organization_id
      group by t.owner_approval_round
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(private.owner_approval_item(id)
        || jsonb_build_object('approvalRound',approval_round,'latestRound',latest_round)
        order by requested_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select id from page order by requested_at,id limit 1) end,
      'latestReview',(select review from latest_review)
    )
  );
end;
$$;

create or replace function public.get_operator_owner_approval_detail(p_organization_id uuid,p_approval_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  return coalesce((
    select jsonb_build_object('items',jsonb_build_array(private.owner_approval_item(r.id)
        || jsonb_build_object('approvalRound',r.approval_round,'latestRound',w.owner_approval_round)),
      'maintenanceRequestId',case when private.has_property_access(w.property_id,'maintenance.read')
        or private.has_property_access(w.property_id,'maintenance.manage') then w.maintenance_request_id end)
    from public.owner_approval_requests r
    join public.work_orders w on w.organization_id=r.organization_id and w.property_id=r.property_id and w.id=r.work_order_id
    where r.organization_id=p_organization_id and r.id=p_approval_id
      and (private.has_property_access(r.property_id,'maintenance.manage')
        or private.has_property_access(r.property_id,'owner.manage'))
  ),jsonb_build_object('items','[]'::jsonb,'maintenanceRequestId',null));
end;
$$;

commit;
