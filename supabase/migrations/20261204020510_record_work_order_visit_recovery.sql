-- W5: Operator-recorded visit recovery preserves prior appointments and approval state.
begin;

create table private.work_order_visit_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  work_order_id uuid not null,
  actor_user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  request_hash text not null,
  action text not null check (action in ('no_show','reschedule','parts_delay','resume_after_parts')),
  reason text not null check (length(reason) between 3 and 500),
  previous_start timestamptz,
  previous_end timestamptz,
  scheduled_start timestamptz,
  scheduled_end timestamptz,
  result_status public.work_order_status not null,
  work_order_version integer not null check (work_order_version>1),
  created_at timestamptz not null default now(),
  foreign key (organization_id,work_order_id) references public.work_orders(organization_id,id) on delete restrict,
  unique (organization_id,actor_user_id,operation_id),
  unique (work_order_id,work_order_version)
);
alter table private.work_order_visit_events enable row level security;
revoke all on private.work_order_visit_events from public,anon,authenticated,service_role;

create function public.record_work_order_visit_change(
  p_organization_id uuid,p_work_order_id uuid,p_expected_version integer,p_operation_id uuid,p_action text,
  p_reason text,p_scheduled_start timestamptz,p_scheduled_end timestamptz
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_work public.work_orders%rowtype;
  v_previous private.work_order_visit_events%rowtype;
  v_prior_action text;
  v_request_hash text;
  v_event_id uuid:=gen_random_uuid();
  v_correlation uuid:=gen_random_uuid();
  v_start timestamptz;
  v_end timestamptz;
  v_status public.work_order_status;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_work_order_id is null or p_expected_version is null or p_expected_version<1 or p_operation_id is null
    or p_action is null or p_action not in ('no_show','reschedule','parts_delay','resume_after_parts')
    or length(trim(coalesce(p_reason,''))) not between 3 and 500
    or (p_action<>'reschedule' and (p_scheduled_start is not null or p_scheduled_end is not null)) then
    raise exception using errcode='22023',message='INVALID_VISIT_UPDATE';
  end if;

  perform private.lock_authority_write('staff',p_organization_id);
  select * into v_work from public.work_orders w
  where w.organization_id=p_organization_id and w.id=p_work_order_id for update;
  if not found or not private.has_property_access(v_work.property_id,'maintenance.manage') then
    raise exception using errcode='P0002',message='WORK_ORDER_VISIT_NOT_FOUND';
  end if;
  v_request_hash:=encode(sha256(convert_to(jsonb_build_array(
    p_work_order_id,p_expected_version,p_action,trim(p_reason),p_scheduled_start,p_scheduled_end
  )::text,'UTF8')),'hex');
  select * into v_previous from private.work_order_visit_events e
  where e.organization_id=p_organization_id and e.actor_user_id=v_actor and e.operation_id=p_operation_id;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    return jsonb_build_object('eventId',v_previous.id,'status',v_previous.result_status,'version',v_previous.work_order_version,'replayed',true);
  end if;
  if v_work.version<>p_expected_version then
    raise exception using errcode='40001',message='WORK_ORDER_VERSION_CONFLICT';
  end if;

  v_status:=v_work.status;
  v_start:=v_work.scheduled_start;
  v_end:=v_work.scheduled_end;
  if p_action='no_show' then
    if v_work.status<>'scheduled' or v_work.vendor_id is null or v_end is null or v_end>statement_timestamp() then
      raise exception using errcode='23514',message='WORK_ORDER_NO_SHOW_UNAVAILABLE';
    end if;
    v_status:='accepted';
    v_start:=null;
    v_end:=null;
  elsif p_action='reschedule' then
    if v_work.status not in ('accepted','scheduled') then
      raise exception using errcode='23514',message='WORK_ORDER_RESCHEDULE_UNAVAILABLE';
    end if;
    if p_scheduled_start is null or p_scheduled_end is null or not isfinite(p_scheduled_start)
      or not isfinite(p_scheduled_end) or p_scheduled_start<=statement_timestamp() or p_scheduled_end<=p_scheduled_start then
      raise exception using errcode='22023',message='INVALID_SCHEDULE_WINDOW';
    end if;
    v_status:='scheduled';
    v_start:=p_scheduled_start;
    v_end:=p_scheduled_end;
  else
    if v_work.status<>'in_progress' then
      raise exception using errcode='23514',message='WORK_ORDER_PARTS_UPDATE_UNAVAILABLE';
    end if;
    select e.action into v_prior_action from private.work_order_visit_events e where e.work_order_id=p_work_order_id
      order by e.work_order_version desc limit 1;
    if (p_action='resume_after_parts' and v_prior_action is distinct from 'parts_delay')
      or (p_action='parts_delay' and v_prior_action is not distinct from 'parts_delay') then
      raise exception using errcode='23514',message='WORK_ORDER_PARTS_UPDATE_UNAVAILABLE';
    end if;
  end if;

  update public.work_orders set status=v_status,scheduled_start=v_start,scheduled_end=v_end,version=version+1
  where id=v_work.id;
  if v_status is distinct from v_work.status then
    update public.maintenance_requests mr set status=case v_status
      when 'accepted' then 'triaged'::public.maintenance_status
      when 'scheduled' then 'scheduled'::public.maintenance_status
      else mr.status end
    where mr.organization_id=p_organization_id and mr.id=v_work.maintenance_request_id;
  end if;

  insert into private.work_order_visit_events(id,organization_id,work_order_id,actor_user_id,operation_id,request_hash,
    action,reason,previous_start,previous_end,scheduled_start,scheduled_end,result_status,work_order_version)
  values (v_event_id,p_organization_id,v_work.id,v_actor,p_operation_id,v_request_hash,p_action,trim(p_reason),
    v_work.scheduled_start,v_work.scheduled_end,v_start,v_end,v_status,v_work.version+1);

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
  values (p_organization_id,v_actor,'user','work_order.visit_recorded','work_order',v_work.id,v_correlation,
    jsonb_build_object('status',v_work.status,'scheduledStart',v_work.scheduled_start,'scheduledEnd',v_work.scheduled_end),
    jsonb_build_object('eventId',v_event_id,'action',p_action,'status',v_status,'version',v_work.version+1,'scheduledStart',v_start,'scheduledEnd',v_end));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'work_order.visit_recorded','work_order',v_work.id,v_correlation,
    jsonb_build_object('eventId',v_event_id,'workOrderId',v_work.id,'maintenanceRequestId',v_work.maintenance_request_id,'action',p_action));
  if v_status is distinct from v_work.status then
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'work_order.status_changed','work_order',v_work.id,v_correlation,
      jsonb_build_object('workOrderId',v_work.id,'from',v_work.status,'to',v_status,'actorType','user'));
  end if;

  return jsonb_build_object('eventId',v_event_id,'status',v_status,'version',v_work.version+1,'replayed',false);
end;
$$;
revoke all on function public.record_work_order_visit_change(uuid,uuid,integer,uuid,text,text,timestamptz,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.record_work_order_visit_change(uuid,uuid,integer,uuid,text,text,timestamptz,timestamptz) to authenticated;

create function public.get_operator_work_order_visit_history(
  p_organization_id uuid,p_work_order_id uuid,p_before_version integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_work public.work_orders%rowtype;
  v_latest_action text;
begin
  perform private.enter_organization_context(p_organization_id);
  select * into v_work from public.work_orders w
  where w.organization_id=p_organization_id and w.id=p_work_order_id
    and (private.has_property_access(w.property_id,'maintenance.read') or private.has_property_access(w.property_id,'maintenance.manage'));
  if not found then return null; end if;
  select e.action into v_latest_action from private.work_order_visit_events e
    where e.organization_id=p_organization_id and e.work_order_id=p_work_order_id
    order by e.work_order_version desc limit 1;
  return (
    with candidates as (
      select e.* from private.work_order_visit_events e
      where e.organization_id=p_organization_id and e.work_order_id=p_work_order_id
        and (p_before_version is null or e.work_order_version<p_before_version)
      order by e.work_order_version desc limit 11
    ), page as (
      select * from candidates order by work_order_version desc limit 10
    )
    select jsonb_build_object(
      'version',v_work.version,
      'availableActions',case
        when not private.has_property_access(v_work.property_id,'maintenance.manage') then '[]'::jsonb
        when v_work.status='scheduled' and v_work.vendor_id is not null and v_work.scheduled_end<=statement_timestamp()
          then jsonb_build_array('no_show','reschedule')
        when v_work.status in ('accepted','scheduled') then jsonb_build_array('reschedule')
        when v_work.status='in_progress' then jsonb_build_array(
          case when v_latest_action='parts_delay' then 'resume_after_parts' else 'parts_delay' end)
        else '[]'::jsonb end,
      'latestAction',v_latest_action,
      'events',coalesce((select jsonb_agg(jsonb_build_object(
        'id',id,'action',action,'reason',reason,'recordedAt',created_at,
        'previousStart',previous_start,'previousEnd',previous_end,
        'scheduledStart',scheduled_start,'scheduledEnd',scheduled_end
      ) order by work_order_version desc) from page),'[]'::jsonb),
      'nextVersion',case when (select count(*) from candidates)>10 then (select min(work_order_version) from page) end
    )
  );
end;
$$;
revoke all on function public.get_operator_work_order_visit_history(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_work_order_visit_history(uuid,uuid,integer) to authenticated;

create function public.get_resident_work_order_visit_update(p_request_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'action',e.action,'recordedAt',e.created_at,'scheduledStart',e.scheduled_start,'scheduledEnd',e.scheduled_end
  )
  from public.maintenance_requests mr
  join public.work_orders w on w.organization_id=mr.organization_id and w.maintenance_request_id=mr.id
  join private.work_order_visit_events e on e.organization_id=w.organization_id and e.work_order_id=w.id
  where mr.id=p_request_id and mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id)
  order by e.created_at desc,e.id desc limit 1
$$;
revoke all on function public.get_resident_work_order_visit_update(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_resident_work_order_visit_update(uuid) to authenticated;

commit;
