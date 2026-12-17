begin;

create table private.tenancy_condition_inspections (
  id uuid primary key,
  organization_id uuid not null,
  tenancy_id uuid not null,
  purpose text not null check (purpose in ('move_in','periodic','move_out')),
  observed_on date not null check (isfinite(observed_on)),
  checklist jsonb not null check (jsonb_typeof(checklist)='array' and jsonb_array_length(checklist) between 1 and 30),
  notes text not null default '' check (length(notes)<=2000),
  version integer not null check (version>0),
  created_by uuid not null references auth.users(id) on delete restrict,
  updated_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finalized_by uuid references auth.users(id) on delete restrict,
  finalized_at timestamptz,
  check ((finalized_by is null)=(finalized_at is null)),
  foreign key (organization_id,tenancy_id) references public.tenancies(organization_id,id) on delete restrict
);
create index tenancy_condition_inspections_history on private.tenancy_condition_inspections(organization_id,tenancy_id,created_at desc,id desc);
alter table private.tenancy_condition_inspections enable row level security;
revoke all on private.tenancy_condition_inspections from public,anon,authenticated,service_role;

create function private.protect_finalized_condition_inspection()
returns trigger language plpgsql set search_path='' as $$
begin
  raise exception using errcode='23514',message='INSPECTION_FINALIZED';
end;
$$;
revoke all on function private.protect_finalized_condition_inspection() from public,anon,authenticated,service_role;
create trigger protect_finalized_condition_inspection before update or delete on private.tenancy_condition_inspections
  for each row when (old.finalized_at is not null) execute function private.protect_finalized_condition_inspection();

create function public.list_tenancy_condition_inspections(
  p_organization_id uuid,p_tenancy_id uuid,p_before_at timestamptz default null,p_before_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_property_id uuid;
  v_result jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  select t.property_id into v_property_id from public.tenancies t
  where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
  if not found then raise exception using errcode='P0002',message='INSPECTIONS_NOT_FOUND'; end if;
  if (p_before_at is null)<>(p_before_id is null) then
    raise exception using errcode='22023',message='INSPECTION_CURSOR_INVALID';
  end if;
  with candidates as (
    select i.id,i.purpose,i.observed_on,i.finalized_at,i.created_at
    from private.tenancy_condition_inspections i
    where i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id
      and (p_before_at is null or (i.created_at,i.id)<(p_before_at,p_before_id))
    order by i.created_at desc,i.id desc limit 26
  ), page as (
    select * from candidates order by created_at desc,id desc limit 25
  )
  select jsonb_build_object(
    'canManage',private.has_property_access(v_property_id,'lease.manage'),
    'items',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'purpose',i.purpose,'observedOn',i.observed_on,
      'finalizedAt',i.finalized_at) order by i.created_at desc,i.id desc) from page i),'[]'::jsonb),
    'nextCursor',case when (select count(*) from candidates)=26 then (
      select jsonb_build_object('createdAt',created_at,'id',id) from page order by created_at,id limit 1) end
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.list_tenancy_condition_inspections(uuid,uuid,timestamptz,uuid) from public,anon,service_role;
grant execute on function public.list_tenancy_condition_inspections(uuid,uuid,timestamptz,uuid) to authenticated;

create function public.get_tenancy_condition_inspection(p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_result jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  select jsonb_build_object('id',i.id,'purpose',i.purpose,'observedOn',i.observed_on,'checklist',i.checklist,
      'notes',i.notes,'version',i.version,'finalizedAt',i.finalized_at)
    into v_result
  from private.tenancy_condition_inspections i
  join public.tenancies t on t.organization_id=i.organization_id and t.id=i.tenancy_id
  where i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id and i.id=p_inspection_id
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
  if not found then raise exception using errcode='P0002',message='INSPECTION_NOT_FOUND'; end if;
  return v_result;
end;
$$;
revoke all on function public.get_tenancy_condition_inspection(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.get_tenancy_condition_inspection(uuid,uuid,uuid) to authenticated;

create function public.save_tenancy_condition_inspection(
  p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid,p_expected_version integer,p_operation_id uuid,
  p_purpose text,p_observed_on date,p_checklist jsonb,p_notes text,p_finalize boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_actor_scope text:='user:'||v_actor::text;
  v_time_zone text;
  v_items jsonb;
  v_notes text:=trim(coalesce(p_notes,''));
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_inspection private.tenancy_condition_inspections%rowtype;
  v_response jsonb;
  v_event text;
begin
  perform private.enter_organization_context(p_organization_id);
  select p.time_zone into v_time_zone from public.tenancies t
  join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
  where t.organization_id=p_organization_id and t.id=p_tenancy_id and private.has_property_access(t.property_id,'lease.manage');
  if not found then raise exception using errcode='42501',message='INSPECTION_MANAGE_DENIED'; end if;
  if p_inspection_id is null or p_operation_id is null or p_expected_version is null or p_expected_version<0
    or p_purpose is null or p_purpose not in ('move_in','periodic','move_out') or p_finalize is null
    or p_observed_on is null or not isfinite(p_observed_on) or p_observed_on>(statement_timestamp() at time zone v_time_zone)::date
    or length(v_notes)>2000 or jsonb_typeof(p_checklist) is distinct from 'array' or pg_column_size(p_checklist)>80000 then
    raise exception using errcode='22023',message='INSPECTION_INPUT_INVALID';
  end if;
  if jsonb_array_length(p_checklist) not between 1 and 30 or exists (
    select 1 from jsonb_array_elements(p_checklist) item where jsonb_typeof(item)<>'object'
  ) then raise exception using errcode='22023',message='INSPECTION_INPUT_INVALID'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_checklist) item
    where jsonb_typeof(item->'label') is distinct from 'string' or length(trim(item->>'label')) not between 1 and 120
      or jsonb_typeof(item->'condition') is distinct from 'string' or item->>'condition' not in ('good','worn','needs_attention','not_assessed')
      or (item?'notes' and (jsonb_typeof(item->'notes')<>'string' or length(trim(item->>'notes'))>500))
      or exists (select 1 from jsonb_object_keys(item) key where key not in ('label','condition','notes'))
  ) then raise exception using errcode='22023',message='INSPECTION_INPUT_INVALID'; end if;
  select jsonb_agg(jsonb_build_object('label',trim(item->>'label'),'condition',item->>'condition',
    'notes',trim(coalesce(item->>'notes',''))) order by ordinal) into v_items
  from jsonb_array_elements(p_checklist) with ordinality entries(item,ordinal);

  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_tenancy_id,p_inspection_id,p_expected_version,
    p_purpose,p_observed_on,v_items,v_notes,p_finalize)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',p_organization_id,v_actor_scope,'SaveTenancyConditionInspection',p_operation_id),0));
  perform pg_advisory_xact_lock(hashtextextended('tenancy-condition-inspection:'||p_inspection_id::text,0));
  if not exists (select 1 from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and private.has_property_access(t.property_id,'lease.manage')) then
    raise exception using errcode='42501',message='INSPECTION_MANAGE_DENIED';
  end if;
  select r.* into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_scope=v_actor_scope
    and r.route='SaveTenancyConditionInspection' and r.idempotency_key=p_operation_id::text;
  if found then
    if v_previous.request_hash<>v_hash or v_previous.state<>'completed' then
      raise exception using errcode='23505',message='INSPECTION_OPERATION_CONFLICT';
    end if;
    return v_previous.response_body;
  end if;
  select i.* into v_inspection from private.tenancy_condition_inspections i where i.id=p_inspection_id;
  if v_inspection.id is not null and (v_inspection.organization_id<>p_organization_id or v_inspection.tenancy_id<>p_tenancy_id) then
    raise exception using errcode='42501',message='INSPECTION_MANAGE_DENIED';
  end if;
  if v_inspection.finalized_at is not null then raise exception using errcode='23514',message='INSPECTION_FINALIZED'; end if;
  if coalesce(v_inspection.version,0)<>p_expected_version then
    raise exception using errcode='23505',message='INSPECTION_VERSION_CONFLICT';
  end if;
  if p_finalize and p_expected_version=0 then raise exception using errcode='23514',message='INSPECTION_DRAFT_REQUIRED'; end if;
  insert into private.tenancy_condition_inspections(id,organization_id,tenancy_id,purpose,observed_on,checklist,notes,version,
    created_by,updated_by,finalized_by,finalized_at)
  values (p_inspection_id,p_organization_id,p_tenancy_id,p_purpose,p_observed_on,v_items,v_notes,p_expected_version+1,
    v_actor,v_actor,case when p_finalize then v_actor end,case when p_finalize then clock_timestamp() end)
  on conflict (id) do update set purpose=excluded.purpose,observed_on=excluded.observed_on,checklist=excluded.checklist,
    notes=excluded.notes,version=excluded.version,updated_by=excluded.updated_by,updated_at=now(),
    finalized_by=excluded.finalized_by,finalized_at=excluded.finalized_at
  returning * into v_inspection;
  v_response:=jsonb_build_object('id',v_inspection.id,'version',v_inspection.version,'finalizedAt',v_inspection.finalized_at);
  v_event:=case when p_finalize then 'tenancy.condition_inspection_finalized' else 'tenancy.condition_inspection_draft_saved' end;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor,'user',v_event,'tenancy_condition_inspection',p_inspection_id,p_operation_id,
    v_response||jsonb_build_object('tenancyId',p_tenancy_id,'purpose',p_purpose,'observedOn',p_observed_on));
  if p_finalize then
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,v_event,'tenancy_condition_inspection',p_inspection_id,p_operation_id,
      v_response||jsonb_build_object('tenancyId',p_tenancy_id));
  end if;
  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,
    response_status,response_body,resource_type,resource_id,state,completed_at,expires_at)
  values (p_organization_id,v_actor,v_actor_scope,'SaveTenancyConditionInspection',p_operation_id::text,v_hash,
    200,v_response,'tenancy_condition_inspection',p_inspection_id,'completed',now(),'infinity'::timestamptz);
  return v_response;
end;
$$;
revoke all on function public.save_tenancy_condition_inspection(uuid,uuid,uuid,integer,uuid,text,date,jsonb,text,boolean) from public,anon,service_role;
grant execute on function public.save_tenancy_condition_inspection(uuid,uuid,uuid,integer,uuid,text,date,jsonb,text,boolean) to authenticated;

commit;
