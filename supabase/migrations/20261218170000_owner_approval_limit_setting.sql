begin;

-- The owner approval limit has driven three rules since phase 6/7, read from
-- organizations.settings->>'work_order_owner_approval_threshold_minor':
--   1. a work order whose estimate is above it needs the owner's approval before work starts;
--   2. a final cost above it waits for the owner before the work order completes;
--   3. an owner approving at or above it must use two-step verification.
-- Nothing in the product could set it, so every workspace ran with no limit. These two functions
-- read and set it. The value stays where the three rules already read it, as a string of digits,
-- in minor units of the workspace's home currency.

create function public.get_owner_approval_limit(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_org public.organizations%rowtype;
begin
  if auth.uid() is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  select * into v_org from public.organizations o where o.id=p_organization_id;
  if not found or not (private.has_org_permission(p_organization_id,'organization.manage')
    or private.has_org_permission(p_organization_id,'maintenance.manage')
    or private.has_org_permission(p_organization_id,'maintenance.read')) then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  return jsonb_build_object(
    'thresholdMinor',case when v_org.settings->>'work_order_owner_approval_threshold_minor' ~ '^[0-9]{1,15}$'
      then (v_org.settings->>'work_order_owner_approval_threshold_minor')::bigint end,
    'currencyCode',case v_org.headquarters_country_code when 'CA' then 'CAD' when 'MX' then 'MXN' else 'USD' end,
    'canManage',private.has_org_permission(p_organization_id,'organization.manage'),
    'version',v_org.version);
end;
$$;
revoke all on function public.get_owner_approval_limit(uuid) from public,anon;
grant execute on function public.get_owner_approval_limit(uuid) to authenticated;

create function public.set_owner_approval_limit(
  p_organization_id uuid,p_threshold_minor bigint,p_expected_version integer,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor_id uuid:=auth.uid();
  v_org public.organizations%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_request_hash text;
  v_correlation_id uuid:=gen_random_uuid();
  v_before bigint;
  v_changed boolean;
  v_version integer;
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_organization_id is null or (p_threshold_minor is not null and p_threshold_minor not between 0 and 100000000000) then
    raise exception using errcode='22003',message='INVALID_OWNER_APPROVAL_LIMIT';
  end if;
  if p_expected_version is null or p_expected_version<1 then
    raise exception using errcode='23514',message='INVALID_EXPECTED_VERSION';
  end if;

  select * into v_org from public.organizations o where o.id=p_organization_id for update;
  if not found then raise exception using errcode='P0002',message='ORGANIZATION_NOT_FOUND'; end if;
  if not private.has_org_permission(p_organization_id,'organization.manage') then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;

  v_request_hash:=encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,
    'thresholdMinor',p_threshold_minor,'expectedVersion',p_expected_version)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetOwnerApprovalLimit' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  -- Guards on current state run after the replay short-circuit.
  if v_org.version<>p_expected_version then
    raise exception using errcode='40001',message='VERSION_CONFLICT';
  end if;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'SetOwnerApprovalLimit',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  v_before:=case when v_org.settings->>'work_order_owner_approval_threshold_minor' ~ '^[0-9]{1,15}$'
    then (v_org.settings->>'work_order_owner_approval_threshold_minor')::bigint end;
  v_changed:=v_before is distinct from p_threshold_minor;
  v_version:=v_org.version;
  if v_changed then
    update public.organizations o
    set settings=case when p_threshold_minor is null then o.settings-'work_order_owner_approval_threshold_minor'
        else o.settings||jsonb_build_object('work_order_owner_approval_threshold_minor',p_threshold_minor::text) end,
      version=o.version+1,updated_at=now(),updated_by=v_actor_id
    where o.id=p_organization_id
    returning o.version into v_version;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (p_organization_id,v_actor_id,'user','organization.owner_approval_limit_set','organization',p_organization_id,v_correlation_id,
      jsonb_build_object('thresholdMinor',v_before,'version',v_org.version),
      jsonb_build_object('thresholdMinor',p_threshold_minor,'version',v_version));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'organization.owner_approval_limit_set','organization',p_organization_id,v_correlation_id,
      jsonb_build_object('organizationId',p_organization_id,'thresholdMinor',p_threshold_minor,'previousThresholdMinor',v_before));
  end if;

  v_response:=jsonb_build_object('organizationId',p_organization_id,'thresholdMinor',p_threshold_minor,
    'version',v_version,'changed',v_changed);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='organization',resource_id=p_organization_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='SetOwnerApprovalLimit' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.set_owner_approval_limit(uuid,bigint,integer,text) from public,anon;
grant execute on function public.set_owner_approval_limit(uuid,bigint,integer,text) to authenticated;

commit;
