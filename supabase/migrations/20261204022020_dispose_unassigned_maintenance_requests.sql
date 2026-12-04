begin;

create table private.maintenance_request_dispositions (
  organization_id uuid not null,
  request_id uuid primary key,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  operation_key uuid not null,
  previous_version integer not null check (previous_version>0),
  disposition text not null check (disposition in ('resolved_externally','transferred','duplicate','withdrawn')),
  reason text not null check (length(reason) between 3 and 500),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (organization_id,actor_user_id,operation_key),
  foreign key (organization_id,request_id) references public.maintenance_requests(organization_id,id) on delete restrict
);
alter table private.maintenance_request_dispositions enable row level security;
revoke all on private.maintenance_request_dispositions from public,anon,authenticated,service_role;

create index work_orders_request_history_idx on public.work_orders(maintenance_request_id);

-- Version the row that work-order creation already locks first so repeatable-read
-- callers also see that a directly inserted order raced the closure decision.
create function private.protect_maintenance_request_disposition()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.maintenance_requests set updated_at=now()
    where organization_id=new.organization_id and id=new.maintenance_request_id;
  if exists(select 1 from private.maintenance_request_dispositions d
    where d.organization_id=new.organization_id and d.request_id=new.maintenance_request_id) then
    raise exception using errcode='23514',message='MAINTENANCE_REQUEST_NOT_ELIGIBLE';
  end if;
  return new;
end;
$$;
revoke all on function private.protect_maintenance_request_disposition() from public,anon,authenticated,service_role;
create trigger protect_maintenance_request_disposition before insert on public.work_orders
  for each row execute function private.protect_maintenance_request_disposition();

create function public.get_unassigned_maintenance_disposition(p_organization_id uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  return (
    select jsonb_build_object('version',r.version,
      'canClose',authority.can_manage and r.status in ('new','triaged')
        and not exists(select 1 from public.work_orders w where w.organization_id=r.organization_id and w.maintenance_request_id=r.id),
      'receipt',case when d.request_id is not null then jsonb_build_object('disposition',d.disposition,'recordedAt',d.recorded_at,
        'reason',case when authority.can_manage then d.reason end) end)
    from public.maintenance_requests r
    cross join lateral (select private.has_property_access(r.property_id,'maintenance.manage') as can_manage) authority
    left join private.maintenance_request_dispositions d on d.organization_id=r.organization_id and d.request_id=r.id
    where r.organization_id=p_organization_id and r.id=p_request_id
      and (authority.can_manage or private.has_property_access(r.property_id,'maintenance.read'))
  );
end;
$$;
revoke all on function public.get_unassigned_maintenance_disposition(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_unassigned_maintenance_disposition(uuid,uuid) to authenticated;

create function public.close_unassigned_maintenance_request(
  p_organization_id uuid,p_request_id uuid,p_expected_version integer,p_operation_key uuid,
  p_disposition text,p_reason text,p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_request public.maintenance_requests%rowtype;
  v_previous private.maintenance_request_dispositions%rowtype;
  v_reason text:=regexp_replace(coalesce(p_reason,''),'^[[:space:]]+|[[:space:]]+$','','g');
  v_response jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_request_id is null or p_operation_key is null or p_expected_version is null or p_expected_version not between 1 and 2147483646
      or coalesce(p_disposition,'') not in ('resolved_externally','transferred','duplicate','withdrawn')
      or length(v_reason) not between 3 and 500 or p_confirmed is distinct from true then
    raise exception using errcode='22023',message='INVALID_MAINTENANCE_DISPOSITION';
  end if;
  if not exists(select 1 from public.maintenance_requests r where r.organization_id=p_organization_id and r.id=p_request_id
    and private.has_property_access(r.property_id,'maintenance.manage')) then
    raise exception using errcode='P0002',message='MAINTENANCE_REQUEST_NOT_FOUND';
  end if;
  perform private.lock_authority_write('staff',p_organization_id);
  select r.* into v_request from public.maintenance_requests r
    where r.organization_id=p_organization_id and r.id=p_request_id for no key update;
  if not found or not private.has_property_access(v_request.property_id,'maintenance.manage') then
    raise exception using errcode='P0002',message='MAINTENANCE_REQUEST_NOT_FOUND';
  end if;
  select d.* into v_previous from private.maintenance_request_dispositions d where d.organization_id=p_organization_id
    and d.actor_user_id=v_actor and d.operation_key=p_operation_key;
  if found then
    if (v_previous.request_id,v_previous.previous_version,v_previous.disposition,v_previous.reason)
      is distinct from (p_request_id,p_expected_version,p_disposition,v_reason) then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('requestId',v_previous.request_id,'status','closed','version',v_previous.previous_version+1,
      'disposition',v_previous.disposition,'recordedAt',v_previous.recorded_at);
  end if;
  if v_request.version<>p_expected_version then
    raise exception using errcode='40001',message='MAINTENANCE_REQUEST_VERSION_CHANGED';
  end if;
  if v_request.status not in ('new','triaged') or exists(select 1 from public.work_orders w
    where w.organization_id=p_organization_id and w.maintenance_request_id=p_request_id) then
    raise exception using errcode='55000',message='MAINTENANCE_DISPOSITION_UNAVAILABLE';
  end if;

  insert into private.maintenance_request_dispositions(organization_id,request_id,actor_user_id,operation_key,
    previous_version,disposition,reason)
  values(p_organization_id,p_request_id,v_actor,p_operation_key,p_expected_version,p_disposition,v_reason) returning * into v_previous;
  update public.maintenance_requests set status='closed',version=version+1,closed_at=v_previous.recorded_at
    where organization_id=p_organization_id and id=p_request_id;
  v_response:=jsonb_build_object('requestId',p_request_id,'status','closed','version',p_expected_version+1,
    'disposition',v_previous.disposition,'recordedAt',v_previous.recorded_at);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values(p_organization_id,v_actor,'user','maintenance_request.closed_without_work_order','maintenance_request',p_request_id,p_operation_key,v_response);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,'maintenance_request.closed_without_work_order','maintenance_request',p_request_id,p_operation_key,
    v_response-'disposition');
  return v_response;
end;
$$;
revoke all on function public.close_unassigned_maintenance_request(uuid,uuid,integer,uuid,text,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.close_unassigned_maintenance_request(uuid,uuid,integer,uuid,text,text,boolean)
  to authenticated;

-- An externally handled, transferred, duplicate or withdrawn request need
-- not represent completed Crecy repair work. The resident sees a closed case.
do $migration$
declare
  v_projection regprocedure;
  v_definition text;
  v_before text:=$match$when 'completed' then 'completed' when 'closed' then 'completed' else 'canceled' end$match$;
  v_after text:=$replacement$when 'completed' then 'completed' when 'closed' then case when exists (
            select 1 from private.maintenance_request_dispositions d
            where d.organization_id=mr.organization_id and d.request_id=mr.id
          ) then 'closed' else 'completed' end else 'canceled' end$replacement$;
begin
  foreach v_projection in array array['private.resident_maintenance_item(uuid)'::regprocedure,
    'public.get_resident_maintenance_workspace()'::regprocedure] loop
    v_definition:=pg_get_functiondef(v_projection);
    if length(v_definition)-length(replace(v_definition,v_before,''))<>length(v_before) then
      raise exception 'Maintenance disposition could not match the resident status projection in %',v_projection;
    end if;
    execute replace(v_definition,v_before,v_after);
  end loop;
end;
$migration$;

commit;
