begin;

create index operator_owner_approval_queue_idx on public.owner_approval_requests
  (organization_id,(status='pending'),requested_at desc,id desc);

create function public.get_operator_owner_approval_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_pending boolean:=p_view='open';
  v_requested_at timestamptz;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('open','history')
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_APPROVAL_PAGE';
  end if;

  if p_after_id is not null then
    select r.requested_at into v_requested_at from public.owner_approval_requests r
    where r.id=p_after_id and r.organization_id=p_organization_id and (r.status='pending')=v_pending
      and (private.has_property_access(r.property_id,'maintenance.manage')
        or private.has_property_access(r.property_id,'owner.manage'));
    if not found then raise exception using errcode='22023',message='INVALID_APPROVAL_CURSOR'; end if;
  end if;

  return (
    with scoped as not materialized (
      select r.id,r.requested_at,r.status='pending' as pending
      from public.owner_approval_requests r
      where r.organization_id=p_organization_id
        and (private.has_property_access(r.property_id,'maintenance.manage')
          or private.has_property_access(r.property_id,'owner.manage'))
    ), matching as (
      select id,requested_at from scoped
      where pending=v_pending and (p_after_id is null or (requested_at,id)<(v_requested_at,p_after_id))
      order by requested_at desc,id desc
      limit p_limit+1
    ), page as (
      select id,requested_at from matching order by requested_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object(
        'open',count(*) filter (where pending),
        'history',count(*) filter (where not pending)
      ) from scoped),
      'items',coalesce((select jsonb_agg(private.owner_approval_item(id) order by requested_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select id from page order by requested_at,id limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_operator_owner_approval_page(uuid,text,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_owner_approval_page(uuid,text,uuid,integer) to authenticated;

create function public.get_operator_owner_approval_detail(p_organization_id uuid,p_approval_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  return coalesce((
    select jsonb_build_object('items',jsonb_build_array(private.owner_approval_item(r.id)),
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
revoke all on function public.get_operator_owner_approval_detail(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_owner_approval_detail(uuid,uuid) to authenticated;

commit;
