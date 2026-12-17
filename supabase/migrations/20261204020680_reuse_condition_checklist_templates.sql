begin;

create table private.condition_checklist_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  property_id uuid not null,
  source_inspection_id uuid not null references private.tenancy_condition_inspections(id) on delete restrict,
  source_version integer not null check (source_version>0),
  name text not null check (length(name) between 1 and 80),
  labels text[] not null check (cardinality(labels) between 1 and 30),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  foreign key (organization_id,property_id) references public.properties(organization_id,id) on delete restrict
);
create unique index condition_checklist_templates_active_name on private.condition_checklist_templates
  (organization_id,property_id,lower(name)) where archived_at is null;
alter table private.condition_checklist_templates enable row level security;
revoke all on private.condition_checklist_templates from public,anon,authenticated,service_role;

create function private.condition_template_property(p_organization_id uuid,p_tenancy_id uuid)
returns uuid language plpgsql stable set search_path='' as $$
declare v_property_id uuid;
begin
  perform private.enter_organization_context(p_organization_id);
  select t.property_id into v_property_id from public.tenancies t
  join public.organizations o on o.id=t.organization_id
  where t.organization_id=p_organization_id and t.id=p_tenancy_id and o.customer_path='property_manager'
    and private.has_property_access(t.property_id,'lease.manage');
  if not found then raise exception using errcode='42501',message='INSPECTION_TEMPLATE_SCOPE_DENIED'; end if;
  return v_property_id;
end;
$$;
revoke all on function private.condition_template_property(uuid,uuid) from public,anon,authenticated,service_role;

create function public.list_condition_checklist_templates(p_organization_id uuid,p_tenancy_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_property_id uuid:=private.condition_template_property(p_organization_id,p_tenancy_id);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'itemCount',cardinality(t.labels)) order by lower(t.name),t.id)
    from private.condition_checklist_templates t
    where t.organization_id=p_organization_id and t.property_id=v_property_id and t.archived_at is null
  ),'[]'::jsonb);
end;
$$;
revoke all on function public.list_condition_checklist_templates(uuid,uuid) from public,anon,service_role;
grant execute on function public.list_condition_checklist_templates(uuid,uuid) to authenticated;

create function public.save_condition_checklist_template(
  p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid,p_expected_version integer,p_operation_id uuid,p_name text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_property_id uuid:=private.condition_template_property(p_organization_id,p_tenancy_id);
  v_actor uuid:=auth.uid();
  v_actor_scope text:='user:'||v_actor::text;
  v_name text:=trim(p_name);
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_source private.tenancy_condition_inspections%rowtype;
  v_labels text[];
  v_template_id uuid;
  v_response jsonb;
begin
  if p_inspection_id is null or p_expected_version is null or p_expected_version<1 or p_operation_id is null
    or v_name is null or length(v_name) not between 1 and 80 then
    raise exception using errcode='22023',message='INSPECTION_TEMPLATE_INPUT_INVALID';
  end if;
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_tenancy_id,p_inspection_id,p_expected_version,v_name)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',p_organization_id,v_actor_scope,'SaveConditionChecklistTemplate',p_operation_id),0));
  select r.* into v_previous from private.idempotency_records r where r.organization_id=p_organization_id
    and r.actor_scope=v_actor_scope and r.route='SaveConditionChecklistTemplate' and r.idempotency_key=p_operation_id::text;
  if found then
    if v_previous.request_hash<>v_hash or v_previous.state<>'completed' then
      raise exception using errcode='23505',message='INSPECTION_TEMPLATE_OPERATION_CONFLICT';
    end if;
    return v_previous.response_body;
  end if;

  if not private.lock_workspace_open_for_new_work(p_organization_id) then
    raise exception using errcode='23514',message='INSPECTION_TEMPLATE_WORKSPACE_CLOSED';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('condition-checklist-templates:'||v_property_id::text,0));
  select i.* into v_source from private.tenancy_condition_inspections i
  where i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id and i.id=p_inspection_id for share;
  if not found then raise exception using errcode='P0002',message='INSPECTION_NOT_FOUND'; end if;
  if v_source.version<>p_expected_version then
    raise exception using errcode='23505',message='INSPECTION_VERSION_CONFLICT';
  end if;
  if (select count(*) from private.condition_checklist_templates t
    where t.organization_id=p_organization_id and t.property_id=v_property_id and t.archived_at is null)>=25 then
    raise exception using errcode='23514',message='INSPECTION_TEMPLATE_LIMIT';
  end if;
  if exists(select 1 from private.condition_checklist_templates t
    where t.organization_id=p_organization_id and t.property_id=v_property_id and t.archived_at is null
      and lower(t.name)=lower(v_name)) then
    raise exception using errcode='23505',message='INSPECTION_TEMPLATE_NAME_USED';
  end if;
  select array_agg(item->>'label' order by ordinal) into v_labels
  from jsonb_array_elements(v_source.checklist) with ordinality entries(item,ordinal);
  insert into private.condition_checklist_templates(
    organization_id,property_id,source_inspection_id,source_version,name,labels,created_by)
  values (p_organization_id,v_property_id,p_inspection_id,p_expected_version,v_name,v_labels,v_actor)
  returning id into v_template_id;

  v_response:=jsonb_build_object('id',v_template_id,'name',v_name);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor,'user','tenancy.condition_checklist_template_saved','condition_checklist_template',v_template_id,p_operation_id,
    jsonb_build_object('propertyId',v_property_id,'inspectionId',p_inspection_id,'inspectionVersion',p_expected_version));
  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,
    response_status,response_body,resource_type,resource_id,state,completed_at,expires_at)
  values (p_organization_id,v_actor,v_actor_scope,'SaveConditionChecklistTemplate',p_operation_id::text,v_hash,
    200,v_response,'condition_checklist_template',v_template_id,'completed',now(),'infinity'::timestamptz);
  return v_response;
end;
$$;
revoke all on function public.save_condition_checklist_template(uuid,uuid,uuid,integer,uuid,text) from public,anon,service_role;
grant execute on function public.save_condition_checklist_template(uuid,uuid,uuid,integer,uuid,text) to authenticated;

create function public.apply_condition_checklist_template(
  p_organization_id uuid,p_tenancy_id uuid,p_template_id uuid,p_inspection_id uuid,p_operation_id uuid,p_purpose text,p_observed_on date
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_property_id uuid:=private.condition_template_property(p_organization_id,p_tenancy_id);
  v_actor uuid:=auth.uid();
  v_actor_scope text:='user:'||v_actor::text;
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_labels text[];
  v_items jsonb;
  v_response jsonb;
begin
  if p_template_id is null or p_inspection_id is null or p_operation_id is null then
    raise exception using errcode='22023',message='INSPECTION_TEMPLATE_INPUT_INVALID';
  end if;
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_tenancy_id,p_template_id,p_inspection_id,p_purpose,p_observed_on)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',p_organization_id,v_actor_scope,'ApplyConditionChecklistTemplate',p_operation_id),0));
  select r.* into v_previous from private.idempotency_records r where r.organization_id=p_organization_id
    and r.actor_scope=v_actor_scope and r.route='ApplyConditionChecklistTemplate' and r.idempotency_key=p_operation_id::text;
  if found then
    if v_previous.request_hash<>v_hash or v_previous.state<>'completed' then
      raise exception using errcode='23505',message='INSPECTION_TEMPLATE_OPERATION_CONFLICT';
    end if;
    return v_previous.response_body;
  end if;

  if not private.lock_workspace_open_for_new_work(p_organization_id) then
    raise exception using errcode='23514',message='INSPECTION_TEMPLATE_WORKSPACE_CLOSED';
  end if;
  select t.labels into v_labels from private.condition_checklist_templates t
  where t.organization_id=p_organization_id and t.property_id=v_property_id and t.id=p_template_id and t.archived_at is null for share;
  if not found then raise exception using errcode='P0002',message='INSPECTION_TEMPLATE_NOT_FOUND'; end if;
  select jsonb_agg(jsonb_build_object('label',label,'condition','not_assessed','notes','') order by ordinal) into v_items
  from unnest(v_labels) with ordinality entries(label,ordinal);

  -- A distinct inner operation lets the existing draft writer own validation and version zero.
  v_response:=public.save_tenancy_condition_inspection(p_organization_id,p_tenancy_id,p_inspection_id,0,gen_random_uuid(),
    p_purpose,p_observed_on,v_items,'',false);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor,'user','tenancy.condition_checklist_template_applied','tenancy_condition_inspection',p_inspection_id,p_operation_id,
    jsonb_build_object('tenancyId',p_tenancy_id,'propertyId',v_property_id,'templateId',p_template_id));
  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,
    response_status,response_body,resource_type,resource_id,state,completed_at,expires_at)
  values (p_organization_id,v_actor,v_actor_scope,'ApplyConditionChecklistTemplate',p_operation_id::text,v_hash,
    200,v_response,'tenancy_condition_inspection',p_inspection_id,'completed',now(),'infinity'::timestamptz);
  return v_response;
end;
$$;
revoke all on function public.apply_condition_checklist_template(uuid,uuid,uuid,uuid,uuid,text,date) from public,anon,service_role;
grant execute on function public.apply_condition_checklist_template(uuid,uuid,uuid,uuid,uuid,text,date) to authenticated;

create function public.archive_condition_checklist_template(p_organization_id uuid,p_tenancy_id uuid,p_template_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_property_id uuid:=private.condition_template_property(p_organization_id,p_tenancy_id);
  v_archived_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('condition-checklist-templates:'||v_property_id::text,0));
  select t.archived_at into v_archived_at from private.condition_checklist_templates t
  where t.organization_id=p_organization_id and t.property_id=v_property_id and t.id=p_template_id for update;
  if not found then raise exception using errcode='P0002',message='INSPECTION_TEMPLATE_NOT_FOUND'; end if;
  if v_archived_at is null then
    update private.condition_checklist_templates set archived_at=clock_timestamp() where id=p_template_id
      returning archived_at into v_archived_at;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (p_organization_id,auth.uid(),'user','tenancy.condition_checklist_template_archived','condition_checklist_template',p_template_id,gen_random_uuid(),
      jsonb_build_object('propertyId',v_property_id,'archivedAt',v_archived_at));
  end if;
  return jsonb_build_object('id',p_template_id,'archivedAt',v_archived_at);
end;
$$;
revoke all on function public.archive_condition_checklist_template(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.archive_condition_checklist_template(uuid,uuid,uuid) to authenticated;

commit;
