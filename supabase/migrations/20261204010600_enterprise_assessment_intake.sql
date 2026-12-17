begin;

create table private.enterprise_assessments (
  id uuid primary key default gen_random_uuid(),
  operation_key uuid not null unique,
  request_hash text not null,
  company_name text not null check (length(company_name) between 2 and 120),
  contact_name text not null check (length(contact_name) between 2 and 100),
  contact_email text not null check (length(contact_email) between 3 and 254),
  regions text[] not null check (cardinality(regions) between 1 and 4 and regions <@ array['US', 'CA', 'MX', 'other']),
  unit_range text not null check (unit_range in ('under_500', '500_to_999', '1000_plus')),
  property_range text not null check (property_range in ('1_to_9', '10_to_49', '50_plus', 'unknown')),
  current_system text not null check (current_system in ('spreadsheets', 'property_software', 'manual', 'other')),
  needs text[] not null check (
    cardinality(needs) <= 6
    and needs <@ array['migration', 'accounting', 'staff_access', 'security', 'integrations', 'rollout']
  ),
  assigned_actor_id uuid references private.platform_actors(id) on delete restrict,
  status text not null default 'new' check (status in ('new', 'reviewing', 'contacted', 'accepted', 'validation_handoff', 'closed')),
  accepted_at timestamptz,
  validation_handoff_at timestamptz,
  check (validation_handoff_at is null or (accepted_at is not null and validation_handoff_at >= accepted_at)),
  revision integer not null default 1 check (revision >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days'
);
alter table private.enterprise_assessments enable row level security;
revoke all on table private.enterprise_assessments from public, anon, authenticated, service_role;
create index enterprise_assessments_created_idx on private.enterprise_assessments (created_at desc, id desc);
create index enterprise_assessments_assigned_idx
  on private.enterprise_assessments (assigned_actor_id, created_at desc, id desc);

-- No organization is created and no contact details are copied into the audit event.
create function public.submit_enterprise_assessment(
  p_operation_key uuid,
  p_company_name text,
  p_contact_name text,
  p_contact_email text,
  p_regions text[],
  p_unit_range text,
  p_property_range text,
  p_current_system text,
  p_needs text[],
  p_contact_rate_key text,
  p_source_rate_key text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  assessment private.enterprise_assessments%rowtype;
  payload_hash text;
  email text := lower(trim(p_contact_email));
  selected_regions text[];
  selected_needs text[];
begin
  if p_operation_key is null or email is null or email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception using errcode = '22023', message = 'INVALID_ENTERPRISE_ASSESSMENT';
  end if;

  select array(select distinct r from unnest(p_regions) r order by r)
    into selected_regions;
  select array(select distinct n from unnest(p_needs) n order by n)
    into selected_needs;
  payload_hash := encode(sha256(convert_to(jsonb_build_array(
    trim(p_company_name), trim(p_contact_name), email, selected_regions, p_unit_range,
    p_property_range, p_current_system, selected_needs
  )::text, 'UTF8')), 'hex');

  perform pg_advisory_xact_lock(hashtextextended('enterprise-assessment:' || p_operation_key::text, 0));
  select * into assessment from private.enterprise_assessments a where a.operation_key = p_operation_key;
  if found and assessment.request_hash <> payload_hash then
    raise exception using errcode = '23505', message = 'IDEMPOTENCY_CONFLICT';
  end if;
  if not found then
    if not exists (select 1 from private.platform_actors a where a.status = 'active' and a.platform_role = 'platform_admin') then
      raise exception using errcode = '55000', message = 'ASSESSMENT_REVIEW_UNAVAILABLE';
    end if;
    if not (public.claim_public_signup_attempt(p_contact_rate_key, p_source_rate_key)->>'allowed')::boolean then
      return jsonb_build_object('rateLimited', true);
    end if;

    insert into private.enterprise_assessments (
      operation_key, request_hash, company_name, contact_name, contact_email, regions,
      unit_range, property_range, current_system, needs
    ) values (
      p_operation_key, payload_hash, trim(p_company_name), trim(p_contact_name), email, selected_regions,
      p_unit_range, p_property_range, p_current_system, selected_needs
    ) returning * into assessment;

    insert into audit.audit_events (actor_type, action_code, resource_type, resource_id, correlation_id)
    values ('system', 'enterprise_assessment.received', 'enterprise_assessment', assessment.id, assessment.id);
    insert into private.outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
    values ('enterprise_assessment.received', 'enterprise_assessment', assessment.id, assessment.id,
      jsonb_build_object('assessmentId', assessment.id));
  end if;

  return jsonb_build_object('reference', assessment.id, 'receivedAt', assessment.created_at);
end;
$$;
revoke all on function public.submit_enterprise_assessment(uuid,text,text,text,text[],text,text,text,text[],text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.submit_enterprise_assessment(uuid,text,text,text,text[],text,text,text,text[],text,text)
  to service_role;

create function private.enterprise_assessment_actor()
returns private.platform_actors
language plpgsql stable security definer set search_path = ''
as $$
declare
  actor private.platform_actors%rowtype;
begin
  select * into actor from private.platform_actors a where a.user_id = auth.uid() and a.status = 'active';
  if not found then
    raise exception using errcode = '42501', message = 'NOT_PLATFORM_ACTOR';
  end if;
  if coalesce(auth.jwt()->>'aal', '') <> 'aal2' then
    raise exception using errcode = '42501', message = 'MFA_STEP_UP_REQUIRED';
  end if;
  return actor;
end;
$$;
revoke all on function private.enterprise_assessment_actor() from public, anon, authenticated, service_role;

create function public.list_enterprise_assessments(
  p_history boolean default false, p_cursor_at timestamptz default null, p_cursor_id uuid default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  actor private.platform_actors%rowtype := private.enterprise_assessment_actor();
  result jsonb;
begin
  if (p_cursor_at is null) <> (p_cursor_id is null) then
    raise exception using errcode = '22023', message = 'INVALID_ASSESSMENT_CURSOR';
  end if;

  select jsonb_build_object(
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'assessmentId', r.id, 'companyName', r.company_name, 'unitRange', r.unit_range,
      'regions', r.regions, 'status', case when r.expires_at <= now() and r.status <> 'closed' then 'expired' else r.status end,
      'assignedTo', r.assigned_to, 'createdAt', r.created_at
    ) order by r.created_at desc, r.id desc), '[]'::jsonb)
  ) into result
  from (
    select a.id, a.company_name, a.unit_range, a.regions, a.status, a.created_at, a.expires_at,
      case when s.status = 'active' then coalesce(s.display_name, 'Platform staff') end as assigned_to
    from private.enterprise_assessments a
    left join private.platform_actors s on s.id = a.assigned_actor_id
    where (actor.platform_role = 'platform_admin' or a.assigned_actor_id = actor.id)
      and (coalesce(p_history, false) = (a.status = 'closed' or a.expires_at <= now()))
      and (p_cursor_at is null or (a.created_at, a.id) < (p_cursor_at, p_cursor_id))
    order by a.created_at desc, a.id desc limit 26
  ) r;
  return result;
end;
$$;
revoke all on function public.list_enterprise_assessments(boolean,timestamptz,uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_enterprise_assessments(boolean,timestamptz,uuid) to authenticated;

create function public.get_enterprise_assessment(p_assessment_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor private.platform_actors%rowtype := private.enterprise_assessment_actor();
  assessment private.enterprise_assessments%rowtype;
  assignees jsonb := '[]'::jsonb;
begin
  select * into assessment from private.enterprise_assessments a
  where a.id = p_assessment_id and (actor.platform_role = 'platform_admin' or a.assigned_actor_id = actor.id);
  if not found then
    raise exception using errcode = 'P0002', message = 'ASSESSMENT_NOT_FOUND';
  end if;

  if actor.platform_role = 'platform_admin' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'actorId', a.id, 'label', coalesce(a.display_name, 'Staff ' || left(a.id::text, 8))
    ) order by a.display_name, a.id), '[]'::jsonb) into assignees
    from private.platform_actors a where a.status = 'active';
  end if;
  insert into audit.audit_events (actor_user_id, actor_type, action_code, resource_type, resource_id, correlation_id)
  values (actor.user_id, 'support', 'enterprise_assessment.viewed', 'enterprise_assessment', assessment.id, gen_random_uuid());

  return jsonb_build_object(
    'assessmentId', assessment.id, 'companyName', assessment.company_name, 'contactName', assessment.contact_name,
    'contactEmail', assessment.contact_email, 'regions', assessment.regions, 'unitRange', assessment.unit_range,
    'propertyRange', assessment.property_range, 'currentSystem', assessment.current_system, 'needs', assessment.needs,
    'status', case when assessment.expires_at <= now() and assessment.status <> 'closed' then 'expired' else assessment.status end,
    'revision', assessment.revision, 'createdAt', assessment.created_at, 'expiresAt', assessment.expires_at,
    'acceptedAt', assessment.accepted_at, 'validationHandoffAt', assessment.validation_handoff_at,
    'assignedActorId', assessment.assigned_actor_id, 'canAssign', actor.platform_role = 'platform_admin',
    'assignees', assignees
  );
end;
$$;
revoke all on function public.get_enterprise_assessment(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_enterprise_assessment(uuid) to authenticated;

create function public.update_enterprise_assessment(
  p_assessment_id uuid,
  p_expected_revision integer,
  p_action text,
  p_assigned_actor_id uuid,
  p_operation_key uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor private.platform_actors%rowtype := private.enterprise_assessment_actor();
  assessment private.enterprise_assessments%rowtype;
  previous private.idempotency_records%rowtype;
  payload_hash text;
  next_status text;
  next_assignee uuid;
  result jsonb;
  correlation uuid := gen_random_uuid();
begin
  if p_expected_revision is null or p_operation_key is null or p_action is null
    or p_action not in ('assign', 'contact', 'accept', 'handoff', 'close') or (p_action <> 'assign' and p_assigned_actor_id is not null) then
    raise exception using errcode = '22023', message = 'INVALID_ASSESSMENT_UPDATE';
  end if;

  -- A concurrent suspension must take effect before any later mutation by that staff account.
  perform 1 from private.platform_actors a where a.id = actor.id and a.status = 'active' for share;
  if not found then
    raise exception using errcode = '42501', message = 'NOT_PLATFORM_ACTOR';
  end if;
  if p_action in ('assign', 'accept') and actor.platform_role <> 'platform_admin' then
    raise exception using errcode = '42501', message = 'NOT_PLATFORM_ADMIN';
  end if;
  select * into assessment from private.enterprise_assessments a
  where a.id = p_assessment_id and (actor.platform_role = 'platform_admin' or a.assigned_actor_id = actor.id)
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'ASSESSMENT_NOT_FOUND';
  end if;

  payload_hash := encode(sha256(convert_to(jsonb_build_array(p_assessment_id, p_expected_revision,
    p_action, p_assigned_actor_id)::text, 'UTF8')), 'hex');
  perform pg_advisory_xact_lock(hashtextextended('enterprise-assessment-update:' || actor.id::text || ':' || p_operation_key::text, 0));
  select * into previous from private.idempotency_records r where r.organization_id is null
    and r.actor_user_id = actor.user_id and r.route = 'UpdateEnterpriseAssessment' and r.idempotency_key = p_operation_key::text;
  if found then
    if previous.request_hash <> payload_hash then
      raise exception using errcode = '23505', message = 'IDEMPOTENCY_CONFLICT';
    end if;
    return previous.response_body;
  end if;

  if assessment.revision <> p_expected_revision then
    raise exception using errcode = '40001', message = 'ASSESSMENT_REVISION_CHANGED';
  end if;
  if assessment.status = 'closed' or assessment.expires_at <= now() then
    raise exception using errcode = '55000', message = 'ASSESSMENT_NOT_OPEN';
  end if;
  next_assignee := assessment.assigned_actor_id;
  if p_action in ('contact', 'accept', 'handoff') then
    if next_assignee is null then
      raise exception using errcode = '55000', message = 'ASSESSMENT_ASSIGNMENT_REQUIRED';
    end if;
    perform 1 from private.platform_actors a where a.id = next_assignee and a.status = 'active' for share;
    if not found then
      raise exception using errcode = 'P0002', message = 'ASSESSMENT_ASSIGNEE_UNAVAILABLE';
    end if;
  end if;
  case p_action
    when 'assign' then
      if p_assigned_actor_id is not null then
        perform 1 from private.platform_actors a where a.id = p_assigned_actor_id and a.status = 'active' for share;
        if not found then
          raise exception using errcode = 'P0002', message = 'ASSESSMENT_ASSIGNEE_UNAVAILABLE';
        end if;
      end if;
      next_assignee := p_assigned_actor_id;
      next_status := case when assessment.status in ('contacted', 'accepted', 'validation_handoff') then assessment.status
        when next_assignee is null then 'new' else 'reviewing' end;
    when 'contact' then
      if assessment.status <> 'reviewing' then
        raise exception using errcode = '55000', message = 'ASSESSMENT_TRANSITION_UNAVAILABLE';
      end if;
      next_status := 'contacted';
    when 'accept' then
      if assessment.status <> 'contacted' then
        raise exception using errcode = '55000', message = 'ASSESSMENT_TRANSITION_UNAVAILABLE';
      end if;
      next_status := 'accepted';
    when 'handoff' then
      if assessment.status <> 'accepted' then
        raise exception using errcode = '55000', message = 'ASSESSMENT_TRANSITION_UNAVAILABLE';
      end if;
      next_status := 'validation_handoff';
    when 'close' then next_status := 'closed';
  end case;

  update private.enterprise_assessments set
    assigned_actor_id = next_assignee, status = next_status, revision = revision + 1, updated_at = now(),
    accepted_at = case when p_action = 'accept' then now() else accepted_at end,
    validation_handoff_at = case when p_action = 'handoff' then now() else validation_handoff_at end
  where id = assessment.id;
  result := jsonb_build_object('assessmentId', assessment.id, 'status', next_status, 'revision', assessment.revision + 1);
  insert into private.idempotency_records (
    actor_user_id, route, idempotency_key, request_hash, response_status, response_body,
    resource_type, resource_id, state, completed_at, expires_at
  ) values (
    actor.user_id, 'UpdateEnterpriseAssessment', p_operation_key::text, payload_hash, 200, result,
    'enterprise_assessment', assessment.id, 'completed', now(), now() + interval '24 hours'
  );
  insert into audit.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id, correlation_id, before_data, after_data
  ) values (actor.user_id, 'support', 'enterprise_assessment.' || p_action, 'enterprise_assessment', assessment.id, correlation,
    jsonb_build_object('status', assessment.status, 'assignedActorId', assessment.assigned_actor_id),
    result || jsonb_build_object('assignedActorId', next_assignee));
  insert into private.outbox_events (event_type, aggregate_type, aggregate_id, correlation_id, payload)
  values ('enterprise_assessment.' || p_action, 'enterprise_assessment', assessment.id, correlation, result);
  return result;
end;
$$;
revoke all on function public.update_enterprise_assessment(uuid,integer,text,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.update_enterprise_assessment(uuid,integer,text,uuid,uuid) to authenticated;

commit;
