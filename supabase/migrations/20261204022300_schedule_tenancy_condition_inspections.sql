begin;

alter table private.tenancy_condition_inspections add unique (organization_id,tenancy_id,purpose,id);

create table private.tenancy_condition_inspection_appointments (
  id uuid primary key,
  organization_id uuid not null,
  tenancy_id uuid not null,
  purpose text not null check (purpose in ('move_in','periodic','move_out')),
  scheduled_local timestamp without time zone not null check (isfinite(scheduled_local)),
  time_zone text not null,
  starts_at timestamptz not null check (isfinite(starts_at)),
  assignee_membership_id uuid,
  status text not null check (status in ('scheduled','canceled','report_linked')),
  cancellation_reason text check (length(cancellation_reason) between 3 and 500),
  inspection_id uuid unique,
  version integer not null check (version>0),
  created_at timestamptz not null default statement_timestamp(),
  check ((status='canceled')=(cancellation_reason is not null)),
  check ((status='report_linked')=(inspection_id is not null)),
  foreign key (organization_id,tenancy_id) references public.tenancies(organization_id,id) on delete restrict,
  foreign key (organization_id,assignee_membership_id) references public.organization_memberships(organization_id,id) on delete restrict,
  foreign key (organization_id,tenancy_id,purpose,inspection_id)
    references private.tenancy_condition_inspections(organization_id,tenancy_id,purpose,id) on delete restrict
);
create unique index tenancy_inspection_one_scheduled_purpose
  on private.tenancy_condition_inspection_appointments(organization_id,tenancy_id,purpose) where status='scheduled';
create index tenancy_inspection_appointment_history
  on private.tenancy_condition_inspection_appointments(organization_id,tenancy_id,created_at desc,id desc);
alter table private.tenancy_condition_inspection_appointments enable row level security;
revoke all on private.tenancy_condition_inspection_appointments from public,anon,authenticated,service_role;

create function private.tenancy_inspection_appointment_purposes(p_tenancy_status text)
returns text[] language sql immutable set search_path='' as $$
  select case p_tenancy_status
    when 'scheduled' then array['move_in']
    when 'active' then array['move_in','periodic','move_out']
    when 'notice_given' then array['periodic','move_out']
    when 'move_out_in_progress' then array['periodic','move_out']
    else array[]::text[] end;
$$;
revoke all on function private.tenancy_inspection_appointment_purposes(text) from public,anon,authenticated,service_role;

create function private.resolve_inspection_appointment_start(p_local timestamp without time zone,p_time_zone text)
returns timestamptz language plpgsql stable set search_path='' as $$
declare v_start timestamptz;
begin
  if not exists(select 1 from pg_catalog.pg_timezone_names z where z.name=p_time_zone) then
    raise exception using errcode='23514',message='INSPECTION_APPOINTMENT_TIME_ZONE_INVALID';
  end if;
  v_start:=p_local at time zone p_time_zone;
  if (v_start at time zone p_time_zone)<>p_local then
    raise exception using errcode='22023',message='INSPECTION_APPOINTMENT_LOCAL_TIME_INVALID';
  end if;
  -- PostgreSQL selects one occurrence of a repeated wall time. Check both
  -- neighboring offsets by round-trip, including transitions smaller than one hour.
  if exists (
    select 1 from unnest(array[v_start-interval '24 hours',v_start+interval '24 hours']) as samples(sample_at)
    cross join lateral (select (p_local-((sample_at at time zone p_time_zone)
      -(sample_at at time zone 'UTC'))) at time zone 'UTC' as candidate_at) alternatives
    where candidate_at<>v_start and (candidate_at at time zone p_time_zone)=p_local
  ) then
    raise exception using errcode='22023',message='INSPECTION_APPOINTMENT_LOCAL_TIME_INVALID';
  end if;
  return v_start;
end;
$$;
revoke all on function private.resolve_inspection_appointment_start(timestamp without time zone,text) from public,anon,authenticated,service_role;

create function public.list_tenancy_inspection_appointments(
  p_organization_id uuid,p_tenancy_id uuid,p_before_at timestamptz default null,p_before_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_scope record;
  v_purposes text[];
  v_response jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  select t.property_id,t.status::text as tenancy_status,p.time_zone,
    private.has_property_access(t.property_id,'lease.manage') and not coalesce(a.is_closed,true) as can_manage,
    coalesce(a.allows_new_work,false) and o.status in ('trial','active')
      and u.operational_status='active' and u.archived_at is null as can_admit
  into v_scope
  from public.tenancies t
  join public.organizations o on o.id=t.organization_id and o.customer_path='property_manager'
  join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
  join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id
  left join private.workspace_work_admission a on a.organization_id=t.organization_id
  where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
  if not found then raise exception using errcode='P0002',message='INSPECTION_APPOINTMENTS_NOT_FOUND'; end if;
  if (p_before_at is null)<>(p_before_id is null) then
    raise exception using errcode='22023',message='INSPECTION_APPOINTMENT_CURSOR_INVALID';
  end if;
  v_purposes:=case when v_scope.can_manage and v_scope.can_admit
    then private.tenancy_inspection_appointment_purposes(v_scope.tenancy_status) else array[]::text[] end;

  with candidates as materialized (
    select * from private.operational_follow_up_candidates(p_organization_id,v_scope.property_id,array['lease.manage'])
  ), history as (
    select a.* from private.tenancy_condition_inspection_appointments a
    where a.organization_id=p_organization_id and a.tenancy_id=p_tenancy_id and a.status<>'scheduled'
      and (p_before_at is null or (a.created_at,a.id)<(p_before_at,p_before_id))
    order by a.created_at desc,a.id desc limit 26
  ), history_page as (
    select * from history order by created_at desc,id desc limit 25
  ), page as (
    select * from private.tenancy_condition_inspection_appointments a
    where a.organization_id=p_organization_id and a.tenancy_id=p_tenancy_id and a.status='scheduled'
    union all select * from history_page
  ), visible as (
    select a.*,jsonb_build_object('id',a.id,'purpose',a.purpose,
      'scheduledLocal',to_char(a.scheduled_local,'YYYY-MM-DD"T"HH24:MI'),'timeZone',a.time_zone,'startsAt',a.starts_at,
      'status',a.status,'version',a.version,'inspectionId',a.inspection_id,'cancellationReason',a.cancellation_reason,
      'assigneeMembershipId',case when v_scope.can_manage then c.membership_id end,'assigneeLabel',c.label,
      'assignmentEnded',a.assignee_membership_id is not null and c.membership_id is null,
      'episodeEnded',v_scope.tenancy_status='closed') as item
    from page a left join candidates c on c.membership_id=a.assignee_membership_id
  )
  select jsonb_build_object('timeZone',v_scope.time_zone,'canManage',v_scope.can_manage,'allowedPurposes',to_jsonb(v_purposes),
    'candidates',case when v_scope.can_manage then coalesce((select jsonb_agg(jsonb_build_object(
      'membershipId',c.membership_id,'label',c.label) order by c.is_current_user desc,c.label,c.membership_id) from candidates c),'[]'::jsonb)
      else '[]'::jsonb end,
    'planned',coalesce((select jsonb_agg(item order by starts_at,id) from visible where status='scheduled'),'[]'::jsonb),
    'history',coalesce((select jsonb_agg(item order by created_at desc,id desc) from visible where status<>'scheduled'),'[]'::jsonb),
    'nextCursor',case when (select count(*) from history)=26 then (
      select jsonb_build_object('createdAt',created_at,'id',id) from history_page order by created_at,id limit 1) end)
    into v_response;
  return v_response;
end;
$$;
revoke all on function public.list_tenancy_inspection_appointments(uuid,uuid,timestamptz,uuid) from public,anon,service_role;
grant execute on function public.list_tenancy_inspection_appointments(uuid,uuid,timestamptz,uuid) to authenticated;

create function public.record_tenancy_inspection_appointment(
  p_organization_id uuid,p_tenancy_id uuid,p_appointment_id uuid,p_expected_version integer,p_operation_id uuid,
  p_action text,p_purpose text,p_scheduled_local timestamp without time zone,p_assignee_membership_id uuid,
  p_reason text,p_inspection_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_actor_scope text:='user:'||v_actor::text;
  v_reason text:=nullif(btrim(p_reason),'');
  v_tenancy public.tenancies%rowtype;
  v_unit public.units%rowtype;
  v_appointment private.tenancy_condition_inspection_appointments%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_allows_new_work boolean;
  v_is_closed boolean;
  v_time_zone text;
  v_purpose text;
  v_start timestamptz;
  v_hash text;
  v_response jsonb;
  v_event text;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_appointment_id is null or p_operation_id is null or p_expected_version is null
    or p_expected_version not between 0 and 2147483646
    or p_action is null or p_action not in ('schedule','change','cancel','link_report')
    or (p_action='schedule')<>(p_expected_version=0)
    or (p_action='schedule')<>(p_purpose is not null)
    or (p_purpose is not null and p_purpose not in ('move_in','periodic','move_out'))
    or (p_action in ('schedule','change'))<>(p_scheduled_local is not null)
    or (p_action not in ('schedule','change') and p_assignee_membership_id is not null)
    or (p_action='link_report')<>(p_inspection_id is not null)
    or (p_action='cancel')<>(v_reason is not null)
    or (v_reason is not null and length(v_reason) not between 3 and 500)
    or (p_scheduled_local is not null and (not isfinite(p_scheduled_local)
      or p_scheduled_local<>date_trunc('minute',p_scheduled_local) or extract(year from p_scheduled_local)>9999)) then
    raise exception using errcode='22023',message='INSPECTION_APPOINTMENT_INPUT_INVALID';
  end if;

  select t.* into v_tenancy from public.tenancies t
  join public.organizations o on o.id=t.organization_id and o.customer_path='property_manager'
  where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and private.has_property_access(t.property_id,'lease.manage');
  if not found then raise exception using errcode='P0002',message='INSPECTION_APPOINTMENTS_NOT_FOUND'; end if;
  perform private.lock_authority_write('staff',p_organization_id);
  select u.* into strict v_unit from public.units u where u.organization_id=p_organization_id and u.id=v_tenancy.unit_id for no key update;
  select t.* into v_tenancy from public.tenancies t
  where t.organization_id=p_organization_id and t.id=p_tenancy_id and t.unit_id=v_unit.id
    and private.has_property_access(t.property_id,'lease.manage') for no key update;
  if not found then raise exception using errcode='P0002',message='INSPECTION_APPOINTMENTS_NOT_FOUND'; end if;

  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_tenancy_id,p_appointment_id,p_expected_version,p_action,p_purpose,
    p_scheduled_local,p_assignee_membership_id,v_reason,p_inspection_id)::text,'UTF8')),'hex');
  select r.* into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_scope=v_actor_scope
    and r.route='RecordTenancyInspectionAppointment' and r.idempotency_key=p_operation_id::text;
  if found then
    if v_previous.request_hash<>v_hash or v_previous.state<>'completed' then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return v_previous.response_body;
  end if;

  select a.allows_new_work,a.is_closed into v_allows_new_work,v_is_closed
    from private.workspace_work_admission a where a.organization_id=p_organization_id for share;
  if not found or v_is_closed then
    raise exception using errcode='23514',message='INSPECTION_APPOINTMENT_WORKSPACE_CLOSED'; end if;

  select a.* into v_appointment from private.tenancy_condition_inspection_appointments a
  where a.organization_id=p_organization_id and a.tenancy_id=p_tenancy_id and a.id=p_appointment_id for update;
  if p_action<>'schedule' and not found then raise exception using errcode='P0002',message='INSPECTION_APPOINTMENT_NOT_FOUND'; end if;
  if coalesce(v_appointment.version,0)<>p_expected_version then
    raise exception using errcode='40001',message='INSPECTION_APPOINTMENT_VERSION_CONFLICT';
  end if;
  if p_action<>'schedule' and v_appointment.status<>'scheduled' then
    raise exception using errcode='23514',message='INSPECTION_APPOINTMENT_TERMINAL';
  end if;
  v_purpose:=coalesce(p_purpose,v_appointment.purpose);

  if p_action in ('schedule','change') then
    if not v_allows_new_work
      or not exists(select 1 from public.organizations o
        where o.id=p_organization_id and o.customer_path='property_manager' and o.status in ('trial','active')) then
      raise exception using errcode='23514',message='INSPECTION_APPOINTMENT_WORKSPACE_UNAVAILABLE';
    end if;
    if not (v_purpose=any(private.tenancy_inspection_appointment_purposes(v_tenancy.status::text)))
      or v_unit.operational_status<>'active' or v_unit.archived_at is not null
      or p_scheduled_local::date<v_tenancy.possession_start
      or (v_tenancy.status='scheduled' and v_tenancy.possession_end is not null
        and p_scheduled_local::date>v_tenancy.possession_end) then
      raise exception using errcode='23514',message='INSPECTION_APPOINTMENT_EPISODE_UNAVAILABLE';
    end if;
    select p.time_zone into strict v_time_zone from public.properties p
    where p.organization_id=p_organization_id and p.id=v_tenancy.property_id;
    v_start:=private.resolve_inspection_appointment_start(p_scheduled_local,v_time_zone);
    if v_start<=clock_timestamp() then
      raise exception using errcode='22023',message='INSPECTION_APPOINTMENT_START_PAST';
    end if;
    if p_assignee_membership_id is not null and not exists (
      select 1 from private.operational_follow_up_candidates(p_organization_id,v_tenancy.property_id,array['lease.manage']) c
      where c.membership_id=p_assignee_membership_id
    ) then
      raise exception using errcode='42501',message='INSPECTION_APPOINTMENT_ASSIGNEE_UNAVAILABLE';
    end if;
  elsif p_action='link_report' then
    if not exists(select 1 from private.tenancy_condition_inspections i
      where i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id and i.purpose=v_purpose
        and i.id=p_inspection_id and i.finalized_at is not null) then
      raise exception using errcode='23514',message='INSPECTION_APPOINTMENT_REPORT_UNAVAILABLE';
    end if;
    if exists(select 1 from private.tenancy_condition_inspection_appointments a where a.inspection_id=p_inspection_id) then
      raise exception using errcode='23505',message='INSPECTION_APPOINTMENT_REPORT_ALREADY_LINKED';
    end if;
  end if;

  if p_action='schedule' then
    insert into private.tenancy_condition_inspection_appointments(id,organization_id,tenancy_id,purpose,scheduled_local,
      time_zone,starts_at,assignee_membership_id,status,version)
    values (p_appointment_id,p_organization_id,p_tenancy_id,v_purpose,p_scheduled_local,v_time_zone,v_start,
      p_assignee_membership_id,'scheduled',1) on conflict do nothing returning * into v_appointment;
    if not found then raise exception using errcode='23505',message='INSPECTION_APPOINTMENT_ALREADY_PLANNED'; end if;
  else
    update private.tenancy_condition_inspection_appointments a set
      scheduled_local=coalesce(p_scheduled_local,a.scheduled_local),time_zone=coalesce(v_time_zone,a.time_zone),
      starts_at=coalesce(v_start,a.starts_at),
      assignee_membership_id=case when p_action='change' then p_assignee_membership_id else a.assignee_membership_id end,
      status=case p_action when 'cancel' then 'canceled' when 'link_report' then 'report_linked' else a.status end,
      cancellation_reason=v_reason,inspection_id=p_inspection_id,version=a.version+1
    where a.organization_id=p_organization_id and a.tenancy_id=p_tenancy_id and a.id=p_appointment_id
    returning * into v_appointment;
  end if;

  v_response:=jsonb_build_object('id',v_appointment.id,'version',v_appointment.version,'status',v_appointment.status);
  v_event:=case p_action when 'schedule' then 'tenancy.inspection_appointment_scheduled'
    when 'change' then 'tenancy.inspection_appointment_changed' when 'cancel' then 'tenancy.inspection_appointment_canceled'
    else 'tenancy.inspection_appointment_report_linked' end;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,after_data)
  values (p_organization_id,v_actor,'user',v_event,'tenancy_inspection_appointment',p_appointment_id,p_operation_id,v_reason,
    v_response||jsonb_build_object('tenancyId',p_tenancy_id,'purpose',v_purpose,'startsAt',v_appointment.starts_at,
      'timeZone',v_appointment.time_zone,'assigneeMembershipId',v_appointment.assignee_membership_id,'inspectionId',p_inspection_id));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,v_event,'tenancy_inspection_appointment',p_appointment_id,p_operation_id,
    v_response||jsonb_build_object('tenancyId',p_tenancy_id,'inspectionId',p_inspection_id));
  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,
    response_status,response_body,resource_type,resource_id,state,completed_at,expires_at)
  values (p_organization_id,v_actor,v_actor_scope,'RecordTenancyInspectionAppointment',p_operation_id::text,v_hash,
    200,v_response,'tenancy_inspection_appointment',p_appointment_id,'completed',now(),'infinity'::timestamptz);
  return v_response;
end;
$$;
revoke all on function public.record_tenancy_inspection_appointment(uuid,uuid,uuid,integer,uuid,text,text,timestamp without time zone,uuid,text,uuid)
  from public,anon,service_role;
grant execute on function public.record_tenancy_inspection_appointment(uuid,uuid,uuid,integer,uuid,text,text,timestamp without time zone,uuid,text,uuid)
  to authenticated;

-- The live owner projection includes outstanding plans on retained episodes.
-- Recorded reviews stay immutable and reversible intake pause uses its existing blockers.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_anchor text:=$anchor$      'openMaintenanceRequests',($anchor$;
  v_appointments text:=$count$      'openInspectionAppointments',(select count(*) from private.tenancy_condition_inspection_appointments a
        where a.organization_id=p_organization_id and a.status='scheduled'),
$count$;
begin
  if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
    raise exception 'Inspection appointment readiness could not match the canonical projection';
  end if;
  execute replace(v_definition,v_anchor,v_appointments||v_anchor);
end;
$migration$;

commit;
