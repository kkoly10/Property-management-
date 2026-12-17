begin;

create function public.get_stripe_connection_refresh_context(p_organization_id uuid,p_operating_entity_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_context jsonb;
begin
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2'
    or not private.has_org_permission(p_organization_id,'organization.manage') then
    raise exception using errcode='42501',message='STRIPE_CONNECTION_SCOPE_DENIED';
  end if;
  select jsonb_build_object('providerConnectionId',c.id,'providerAccountId',c.provider_account_id,'revision',c.xmin::text)
    into v_context
  from public.provider_connections c
  join public.operating_entities e on e.organization_id=c.organization_id and e.id=c.operating_entity_id
  where c.organization_id=p_organization_id and c.operating_entity_id=p_operating_entity_id
    and c.provider_code='stripe' and c.status<>'disabled' and e.status in ('draft','active');
  if not found then
    raise exception using errcode='P0002',message='STRIPE_CONNECTION_NOT_FOUND';
  end if;
  return v_context;
end;
$$;

create function public.record_stripe_connection_refresh(
  p_actor_user_id uuid,p_actor_aal text,p_organization_id uuid,p_operating_entity_id uuid,
  p_provider_connection_id uuid,p_provider_account_id text,p_expected_revision text,
  p_capabilities jsonb,p_requirements jsonb,p_charges_enabled boolean,p_payouts_enabled boolean
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_checked_at timestamptz;
  v_connection record;
  v_status text;
  v_changed boolean;
  v_correlation uuid;
  v_result jsonb;
begin
  if p_actor_user_id is null or p_actor_aal is distinct from 'aal2' then
    raise exception using errcode='42501',message='STRIPE_CONNECTION_SCOPE_DENIED';
  end if;
  if p_expected_revision is null or p_expected_revision !~ '^\d+$'
    or p_provider_account_id is null or p_provider_account_id !~ '^acct_[A-Za-z0-9]+$'
    or jsonb_typeof(p_capabilities) is distinct from 'object' or jsonb_typeof(p_requirements) is distinct from 'object'
    or p_charges_enabled is null or p_payouts_enabled is null then
    raise exception using errcode='22023',message='INVALID_STRIPE_CONNECTION_SNAPSHOT';
  end if;

  -- Recheck the actor after waiting so staff changes during the provider request are ordered.
  perform private.lock_authority_write('staff',p_organization_id);
  v_checked_at:=clock_timestamp();
  if not exists (
    select 1 from public.organization_memberships m
    join public.role_permissions rp on rp.role_code=m.role_code
    where m.organization_id=p_organization_id and m.user_id=p_actor_user_id and m.status='active'
      and m.starts_at<=v_checked_at and (m.ends_at is null or m.ends_at>v_checked_at)
      and rp.permission_code in ('*','organization.manage')
  ) then
    raise exception using errcode='42501',message='STRIPE_CONNECTION_SCOPE_DENIED';
  end if;

  -- Match the lock order of the existing onboarding completion.
  perform e.id from public.operating_entities e
  where e.organization_id=p_organization_id and e.id=p_operating_entity_id and e.status in ('draft','active')
  for share;
  if not found then
    raise exception using errcode='P0002',message='STRIPE_CONNECTION_NOT_FOUND';
  end if;
  select c.*,c.xmin::text as revision into v_connection
  from public.provider_connections c
  where c.organization_id=p_organization_id and c.operating_entity_id=p_operating_entity_id
    and c.id=p_provider_connection_id and c.provider_account_id=p_provider_account_id
    and c.provider_code='stripe' and c.status<>'disabled'
  for update;
  if not found then
    raise exception using errcode='P0002',message='STRIPE_CONNECTION_NOT_FOUND';
  end if;

  v_status := case
    when coalesce(p_requirements->>'disabledReason','')<>'' then 'restricted'
    when jsonb_array_length(coalesce(p_requirements->'currentlyDue','[]'::jsonb))>0 then 'requirements_due'
    when p_charges_enabled and p_payouts_enabled then 'enabled'
    else 'pending' end;
  v_changed := (v_connection.status,v_connection.capabilities,v_connection.requirements,
    v_connection.charges_enabled,v_connection.payouts_enabled) is distinct from
    (v_status,p_capabilities,p_requirements,p_charges_enabled,p_payouts_enabled);
  v_result := jsonb_build_object('providerConnectionId',v_connection.id,'status',v_status,
    'chargesEnabled',p_charges_enabled,'payoutsEnabled',p_payouts_enabled,'changed',v_changed);
  if not v_changed then
    return v_result;
  end if;
  if v_connection.revision is distinct from p_expected_revision then
    raise exception using errcode='40001',message='STRIPE_CONNECTION_CHANGED';
  end if;

  update public.provider_connections c set status=v_status,capabilities=p_capabilities,requirements=p_requirements,
    charges_enabled=p_charges_enabled,payouts_enabled=p_payouts_enabled,
    verified_at=case when p_charges_enabled and p_payouts_enabled then coalesce(c.verified_at,now()) end
  where c.organization_id=p_organization_id and c.id=v_connection.id;

  v_correlation:=gen_random_uuid();
  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data
  ) values (p_organization_id,p_actor_user_id,'user','payment_connection.status_refreshed','provider_connection',
    v_connection.id,v_correlation,v_result-'changed');
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'payment_connection.status_refreshed','provider_connection',v_connection.id,v_correlation,v_result-'changed');
  return v_result;
end;
$$;

revoke all on function public.get_stripe_connection_refresh_context(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_stripe_connection_refresh_context(uuid,uuid) to authenticated;
revoke all on function public.record_stripe_connection_refresh(uuid,text,uuid,uuid,uuid,text,text,jsonb,jsonb,boolean,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.record_stripe_connection_refresh(uuid,text,uuid,uuid,uuid,text,text,jsonb,jsonb,boolean,boolean) to service_role;

commit;
