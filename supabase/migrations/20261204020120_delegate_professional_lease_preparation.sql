begin;

-- Preparing commercial terms uses the existing property lease and document
-- permissions. An explicit owner takeover transfers a draft, not signing authority.
create function private.can_prepare_professional_application(p_organization_id uuid,p_property_id uuid)
returns boolean language sql stable set search_path='' as $$
  select private.can_manage_rental_agreement(p_organization_id,p_property_id)
    and private.is_agreement_actor_verified(auth.uid())
    and not exists(select 1 from public.profiles p where p.user_id=auth.uid() and p.status<>'active');
$$;
revoke all on function private.can_prepare_professional_application(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function private.require_rental_application_lease_scope(p_organization_id uuid,p_unit_id uuid)
returns uuid language plpgsql stable security definer set search_path='' as $$
declare
  v_property_id uuid;
begin
  if private.workspace_rental_application_evidence_enabled(p_organization_id) then
    return private.require_homeowner_lease_scope(p_organization_id,p_unit_id);
  end if;
  perform private.enter_organization_context(p_organization_id);
  select u.property_id into v_property_id from public.units u
  join public.properties p on p.organization_id=u.organization_id and p.id=u.property_id
  join public.organizations o on o.id=u.organization_id and o.customer_path='property_manager'
  where u.organization_id=p_organization_id and u.id=p_unit_id and u.archived_at is null
    and u.operational_status='active' and p.archived_at is null and p.status<>'archived'
    and private.can_prepare_professional_application(p_organization_id,u.property_id);
  if not found then raise exception using errcode='42501',message='APPLICATION_LEASE_AUTHORITY_REQUIRED'; end if;
  return v_property_id;
end;
$$;

create or replace function public.get_professional_rental_unit_access(p_organization_id uuid,p_unit_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_property_id uuid;
begin
  perform private.enter_organization_context(p_organization_id);
  select u.property_id into v_property_id from public.units u
  join public.properties p on p.id=u.property_id and p.organization_id=u.organization_id
  join public.organizations o on o.id=u.organization_id and o.customer_path='property_manager'
  where u.organization_id=p_organization_id and u.id=p_unit_id and u.archived_at is null
    and u.operational_status='active' and p.archived_at is null and p.status<>'archived'
    and (private.has_property_access(u.property_id,'lease.manage') or private.has_property_access(u.property_id,'property.manage'));
  if not found then raise exception using errcode='P0002',message='PROFESSIONAL_RENTAL_UNAVAILABLE'; end if;
  return jsonb_build_object('propertyId',v_property_id,'canManageListing',private.can_manage_workspace_rental_listing(p_organization_id,v_property_id),
    'canPrepareApplication',private.can_prepare_professional_application(p_organization_id,v_property_id));
end;
$$;

create function public.get_professional_application_preparation_access(p_organization_id uuid,p_unit_id uuid,p_application_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_property_id uuid;
  v_owner boolean;
  v_actor uuid:=auth.uid();
begin
  if p_application_ids is null or cardinality(p_application_ids)>25 then
    raise exception using errcode='22023',message='APPLICATION_PREPARATION_INPUT_INVALID';
  end if;
  if private.workspace_rental_application_evidence_enabled(p_organization_id) then return '[]'::jsonb; end if;
  v_property_id:=private.require_rental_application_lease_scope(p_organization_id,p_unit_id);
  v_owner:=private.can_manage_workspace_rental_listing(p_organization_id,v_property_id);
  return (select coalesce(jsonb_agg(jsonb_build_object('applicationId',a.id,
    'canContinue',s.actor_user_id=v_actor,'canIssue',v_owner and s.actor_user_id=v_actor,
    'canTakeOver',v_owner and s.actor_user_id<>v_actor and not exists(
      select 1 from private.rental_agreement_application_links l where l.organization_id=s.organization_id and l.setup_id=s.id
    ))),'[]'::jsonb)
    from public.rental_applications a join private.homeowner_lease_setups s
      on s.organization_id=a.organization_id and s.unit_id=a.unit_id and s.source_rental_application_id=a.id
    where a.organization_id=p_organization_id and a.unit_id=p_unit_id and a.property_id=v_property_id
      and a.id=any(p_application_ids) and a.verified_at is not null and a.status='lease_preparation' and s.status='draft');
end;
$$;
revoke all on function public.get_professional_application_preparation_access(uuid,uuid,uuid[]) from public,anon,service_role;
grant execute on function public.get_professional_application_preparation_access(uuid,uuid,uuid[]) to authenticated;

create function public.take_over_professional_application_preparation(
  p_organization_id uuid,p_application_id uuid,p_expected_version integer,p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_actor_scope text:='user:'||v_actor::text;
  v_app public.rental_applications%rowtype;
  v_setup private.homeowner_lease_setups%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_prior_actor uuid;
  v_request_hash text;
  v_response jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_operation_id is null or p_expected_version is null or p_expected_version<1 then
    raise exception using errcode='22023',message='APPLICATION_PREPARATION_INPUT_INVALID';
  end if;
  select a.* into v_app from public.rental_applications a
  join public.organizations o on o.id=a.organization_id and o.customer_path='property_manager'
  where a.organization_id=p_organization_id and a.id=p_application_id
    and private.can_manage_workspace_rental_listing(a.organization_id,a.property_id)
    and private.can_prepare_professional_application(a.organization_id,a.property_id);
  if not found then raise exception using errcode='42501',message='APPLICATION_PREPARATION_TRANSFER_DENIED'; end if;

  perform 1 from public.units u where u.organization_id=p_organization_id and u.id=v_app.unit_id for update;
  select a.* into strict v_app from public.rental_applications a where a.organization_id=p_organization_id and a.id=p_application_id for update;
  perform 1 from public.organization_memberships m
  where m.organization_id=p_organization_id and m.user_id=v_actor and m.role_code='org_owner' and m.status='active'
    and m.starts_at<=clock_timestamp() and (m.ends_at is null or m.ends_at>clock_timestamp()) for share;
  if not found or not private.can_manage_workspace_rental_listing(p_organization_id,v_app.property_id)
    or not private.can_prepare_professional_application(p_organization_id,v_app.property_id) then
    raise exception using errcode='42501',message='APPLICATION_PREPARATION_TRANSFER_DENIED';
  end if;
  v_request_hash:=encode(sha256(convert_to(jsonb_build_array(p_application_id,p_expected_version)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',p_organization_id,v_actor_scope,'TakeOverApplicationPreparation',p_operation_id),0));
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_scope=v_actor_scope
    and r.route='TakeOverApplicationPreparation' and r.idempotency_key=p_operation_id::text;
  if found then
    if v_previous.request_hash<>v_request_hash or v_previous.state<>'completed' then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return v_previous.response_body;
  end if;
  if v_app.version<>p_expected_version then raise exception using errcode='40001',message='APPLICATION_VERSION_CONFLICT'; end if;
  if v_app.status<>'lease_preparation' or v_app.verified_at is null then
    raise exception using errcode='23514',message='APPLICATION_PREPARATION_TRANSFER_UNAVAILABLE';
  end if;
  select * into v_setup from private.homeowner_lease_setups s
  where s.organization_id=p_organization_id and s.unit_id=v_app.unit_id and s.source_rental_application_id=p_application_id
    and s.status='draft' for update;
  if not found or v_setup.actor_user_id=v_actor or exists (
    select 1 from private.rental_agreement_application_links l where l.organization_id=p_organization_id and l.setup_id=v_setup.id
  ) then raise exception using errcode='23514',message='APPLICATION_PREPARATION_TRANSFER_UNAVAILABLE'; end if;
  if exists(select 1 from private.homeowner_lease_setups s where s.organization_id=p_organization_id and s.unit_id=v_app.unit_id
    and s.actor_user_id=v_actor and s.status='draft' and s.id<>v_setup.id) then
    raise exception using errcode='23505',message='LEASE_SETUP_ALREADY_IN_PROGRESS';
  end if;
  v_prior_actor:=v_setup.actor_user_id;
  update private.homeowner_lease_setups set actor_user_id=v_actor,revision=revision+1,last_save_key=p_operation_id,
    last_save_hash=v_request_hash,updated_at=now() where id=v_setup.id returning * into v_setup;
  update public.rental_applications set version=version+1,updated_at=now() where id=p_application_id returning * into v_app;
  v_response:=jsonb_build_object('applicationId',v_app.id,'applicationReference',v_app.public_reference,
    'status',v_app.status,'applicationVersion',v_app.version,'setupId',v_setup.id,'setupRevision',v_setup.revision,'unitId',v_app.unit_id);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values(p_organization_id,v_actor,'user','rental_application.preparation_transferred','rental_application',p_application_id,p_operation_id,
    jsonb_build_object('setupId',v_setup.id,'previousPreparerId',v_prior_actor,'setupRevision',v_setup.revision,'applicationVersion',v_app.version));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,'rental_application.preparation_transferred','rental_application',p_application_id,p_operation_id,
    jsonb_build_object('setupId',v_setup.id,'unitId',v_app.unit_id,'applicationVersion',v_app.version));
  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,
    response_status,response_body,resource_type,resource_id,state,completed_at,expires_at)
  values(p_organization_id,v_actor,v_actor_scope,'TakeOverApplicationPreparation',p_operation_id::text,v_request_hash,
    200,v_response,'rental_application',p_application_id,'completed',now(),'infinity'::timestamptz);
  return v_response;
end;
$$;
revoke all on function public.take_over_professional_application_preparation(uuid,uuid,integer,uuid) from public,anon,service_role;
grant execute on function public.take_over_professional_application_preparation(uuid,uuid,integer,uuid) to authenticated;

create function private.require_professional_activation_owner()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not private.workspace_rental_application_evidence_enabled(new.organization_id) and not exists(
    select 1 from public.units u where u.organization_id=new.organization_id and u.id=new.unit_id
      and private.can_manage_workspace_rental_listing(new.organization_id,u.property_id)
  ) then raise exception using errcode='42501',message='APPLICATION_ACTIVATION_OWNER_REQUIRED'; end if;
  return new;
end;
$$;
revoke all on function private.require_professional_activation_owner() from public,anon,authenticated,service_role;
create trigger require_professional_activation_owner before update of status on private.homeowner_lease_setups
  for each row when (new.status='activated' and old.status<>'activated')
  execute function private.require_professional_activation_owner();

commit;
