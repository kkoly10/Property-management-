begin;

create table private.condition_inspection_repairs (
  inspection_id uuid not null references private.tenancy_condition_inspections(id),
  item_index integer not null check (item_index between 0 and 29),
  maintenance_request_id uuid not null unique references public.maintenance_requests(id),
  submitted_by uuid not null references auth.users(id),
  request_hash text not null,
  primary key (inspection_id,item_index)
);
alter table private.condition_inspection_repairs enable row level security;
revoke all on private.condition_inspection_repairs from public,anon,authenticated,service_role;

create function public.list_condition_inspection_repairs(p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if not exists(
    select 1 from private.tenancy_condition_inspections i join public.tenancies t on t.organization_id=i.organization_id and t.id=i.tenancy_id
    where i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id and i.id=p_inspection_id
      and i.finalized_at is not null and private.has_property_access(t.property_id,'maintenance.manage')
      and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'))
  ) then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('itemIndex',r.item_index,'requestId',m.id,'reference',m.public_reference)
    order by r.item_index) from private.condition_inspection_repairs r join public.maintenance_requests m on m.id=r.maintenance_request_id
    where m.organization_id=p_organization_id and r.inspection_id=p_inspection_id),'[]'::jsonb);
end;
$$;
revoke all on function public.list_condition_inspection_repairs(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.list_condition_inspection_repairs(uuid,uuid,uuid) to authenticated;

create function public.create_condition_inspection_repair(
  p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid,p_item_index integer,p_title text,p_description text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_item jsonb;
  v_tenancy public.tenancies%rowtype;
  v_existing private.condition_inspection_repairs%rowtype;
  v_title text:=nullif(trim(p_title),'');
  v_description text:=nullif(trim(p_description),'');
  v_hash text;
  v_id uuid:=gen_random_uuid();
begin
  perform private.enter_organization_context(p_organization_id);
  if p_item_index is null or p_item_index not between 0 and 29 or v_title is null or length(v_title) not between 3 and 160
    or v_description is null or length(v_description) not between 10 and 4000 then
    raise exception using errcode='22023',message='INSPECTION_REPAIR_INVALID';
  end if;
  perform private.lock_authority_write('staff',p_organization_id);
  select i.checklist->p_item_index into v_item
  from private.tenancy_condition_inspections i join public.tenancies t on t.organization_id=i.organization_id and t.id=i.tenancy_id
  where i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id and i.id=p_inspection_id and i.finalized_at is not null
    and private.has_property_access(t.property_id,'maintenance.manage')
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
  if not found then raise exception using errcode='P0002',message='INSPECTION_NOT_FOUND'; end if;
  if v_item->>'condition' is distinct from 'needs_attention' then
    raise exception using errcode='22023',message='INSPECTION_REPAIR_INVALID';
  end if;
  v_hash:=encode(sha256(convert_to(jsonb_build_array(v_title,v_description)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended('inspection-repair:'||p_inspection_id::text||':'||p_item_index::text,0));
  select * into v_existing from private.condition_inspection_repairs
    where inspection_id=p_inspection_id and item_index=p_item_index;
  if found then
    if v_existing.request_hash<>v_hash then raise exception using errcode='23505',message='INSPECTION_REPAIR_ALREADY_CREATED'; end if;
    return v_existing.maintenance_request_id;
  end if;

  select * into strict v_tenancy from public.tenancies where organization_id=p_organization_id and id=p_tenancy_id;
  if not exists (select 1 from public.units u join public.organizations o on o.id=u.organization_id
    where u.organization_id=p_organization_id and u.id=v_tenancy.unit_id and u.operational_status='active'
      and u.archived_at is null and o.status in ('trial','active')) then
    raise exception using errcode='23514',message='INSPECTION_UNIT_UNAVAILABLE';
  end if;
  -- The work is unit-scoped. No report notes or prior household relationship are copied.
  insert into public.maintenance_requests(id,organization_id,property_id,unit_id,reported_by_user_id,public_reference,category,title,description)
    values(v_id,p_organization_id,v_tenancy.property_id,v_tenancy.unit_id,auth.uid(),
      'MR-'||upper(replace(v_id::text,'-','')),'other',v_title,v_description);
  insert into private.condition_inspection_repairs(inspection_id,item_index,maintenance_request_id,submitted_by,request_hash)
    values(p_inspection_id,p_item_index,v_id,auth.uid(),v_hash);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,auth.uid(),'user','condition_inspection.repair_requested','maintenance_request',v_id,v_id,
      jsonb_build_object('inspectionId',p_inspection_id,'itemIndex',p_item_index));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(p_organization_id,'condition_inspection.repair_requested','maintenance_request',v_id,v_id,jsonb_build_object('requestId',v_id));
  return v_id;
end;
$$;
revoke all on function public.create_condition_inspection_repair(uuid,uuid,uuid,integer,text,text) from public,anon,service_role;
grant execute on function public.create_condition_inspection_repair(uuid,uuid,uuid,integer,text,text) to authenticated;

commit;
