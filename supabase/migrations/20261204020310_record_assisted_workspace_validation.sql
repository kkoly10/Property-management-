begin;

create table private.assisted_workspace_claims (
  assessment_id uuid primary key references private.enterprise_assessments(id) on delete restrict,
  organization_id uuid not null unique references public.organizations(id) on delete restrict,
  claimed_by uuid not null references auth.users(id) on delete restrict,
  claim_key uuid not null,
  claimed_at timestamptz not null default now(),
  revision integer not null default 0 check (revision>=0),
  unique (assessment_id,organization_id)
);
create table private.assisted_validation_receipts (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null,
  organization_id uuid not null,
  import_job_id uuid not null,
  validation_hash text not null check (validation_hash ~ '^[0-9a-f]{64}$'),
  revision integer not null check (revision>0),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  operation_key uuid not null,
  recorded_at timestamptz not null default now(),
  unique (assessment_id,revision),
  unique (organization_id,recorded_by,operation_key),
  foreign key (assessment_id,organization_id)
    references private.assisted_workspace_claims(assessment_id,organization_id) on delete restrict,
  foreign key (organization_id,import_job_id) references public.import_jobs(organization_id,id) on delete restrict
);
alter table private.assisted_workspace_claims enable row level security;
alter table private.assisted_validation_receipts enable row level security;
revoke all on private.assisted_workspace_claims,private.assisted_validation_receipts from public,anon,authenticated,service_role;

create function public.claim_assisted_workspace(p_organization_id uuid,p_assessment_id uuid,p_operation_key uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_verified_email text;
  v_claim private.assisted_workspace_claims%rowtype;
  v_response jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_assessment_id is null or p_operation_key is null then
    raise exception using errcode='22023',message='INVALID_ASSISTED_CLAIM';
  end if;
  if not exists(select 1 from public.organizations o where o.id=p_organization_id
    and o.status in ('trial','active') and o.customer_path='property_manager') then
    raise exception using errcode='55000',message='ASSISTED_WORKSPACE_UNAVAILABLE';
  end if;
  select lower(trim(u.email)) into v_verified_email from auth.users u
    where u.id=(select auth.uid()) and u.email_confirmed_at is not null;
  perform 1 from private.enterprise_assessments a where a.id=p_assessment_id
    and a.contact_email=v_verified_email and a.status='validation_handoff' and a.expires_at>now() for update;
  if not found then
    raise exception using errcode='42501',message='ASSISTED_ASSESSMENT_UNAVAILABLE';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('assisted-workspace:'||p_organization_id::text,0));
  select * into v_claim from private.assisted_workspace_claims a where a.assessment_id=p_assessment_id;
  if found then
    if v_claim.organization_id=p_organization_id and v_claim.claimed_by=(select auth.uid())
      and v_claim.claim_key=p_operation_key then
      return jsonb_build_object('assessmentId',v_claim.assessment_id,'claimedAt',v_claim.claimed_at);
    end if;
    raise exception using errcode='42501',message='ASSISTED_ASSESSMENT_UNAVAILABLE';
  end if;
  if exists(select 1 from private.assisted_workspace_claims a where a.organization_id=p_organization_id) then
    raise exception using errcode='23505',message='ASSISTED_WORKSPACE_ALREADY_LINKED';
  end if;

  insert into private.assisted_workspace_claims(assessment_id,organization_id,claimed_by,claim_key)
  values(p_assessment_id,p_organization_id,auth.uid(),p_operation_key)
  returning * into v_claim;

  v_response:=jsonb_build_object('assessmentId',v_claim.assessment_id,'claimedAt',v_claim.claimed_at);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,
    resource_id,correlation_id,after_data)
  values(p_organization_id,auth.uid(),'user','assisted_implementation.workspace_claimed',
    'assisted_implementation',p_assessment_id,p_operation_key,v_response);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,'assisted_implementation.workspace_claimed','assisted_implementation',
    p_assessment_id,p_operation_key,v_response);
  return v_response;
end;
$$;
revoke all on function public.claim_assisted_workspace(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.claim_assisted_workspace(uuid,uuid,uuid) to authenticated;

create function public.get_assisted_workspace_case(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_result jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  select jsonb_build_object('assessmentId',c.assessment_id,'claimedAt',c.claimed_at,'revision',c.revision,
    'acceptingValidation',a.status='validation_handoff' and a.expires_at>now() and o.status in ('trial','active'),
    'latestValidation',case when r.id is not null then jsonb_build_object(
      'receiptId',r.id,'importJobId',r.import_job_id,'validationHash',r.validation_hash,
      'recordedAt',r.recorded_at,'current',j.status='ready' and j.validation_hash is not distinct from r.validation_hash
    ) end
  ) into v_result
  from private.assisted_workspace_claims c
  join private.enterprise_assessments a on a.id=c.assessment_id
  join public.organizations o on o.id=c.organization_id
  left join private.assisted_validation_receipts r on r.assessment_id=c.assessment_id
    and r.organization_id=c.organization_id and r.revision=c.revision
  left join public.import_jobs j on j.id=r.import_job_id and j.organization_id=r.organization_id
  where c.organization_id=p_organization_id;
  return jsonb_build_object('workspaceCase',v_result);
end;
$$;
revoke all on function public.get_assisted_workspace_case(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_assisted_workspace_case(uuid) to authenticated;

create function public.record_assisted_import_validation(
  p_organization_id uuid,p_assessment_id uuid,p_expected_revision integer,p_import_job_id uuid,
  p_expected_validation_hash text,p_operation_key uuid
) returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_claim private.assisted_workspace_claims%rowtype;
  v_saved private.assisted_validation_receipts%rowtype;
  v_response jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_assessment_id is null or p_operation_key is null or p_import_job_id is null
    or p_expected_revision is null or p_expected_revision<0
    or coalesce(p_expected_validation_hash,'') !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='22023',message='INVALID_ASSISTED_VALIDATION';
  end if;

  -- Review actions and tenant evidence updates synchronize on the case row.
  perform 1 from private.enterprise_assessments a where a.id=p_assessment_id for share;
  select * into v_claim from private.assisted_workspace_claims a
    where a.assessment_id=p_assessment_id and a.organization_id=p_organization_id for update;
  if not found then
    raise exception using errcode='42501',message='ASSISTED_ASSESSMENT_UNAVAILABLE';
  end if;

  select * into v_saved from private.assisted_validation_receipts r
    where r.organization_id=p_organization_id and r.recorded_by=(select auth.uid()) and r.operation_key=p_operation_key;
  if found then
    if v_saved.assessment_id<>p_assessment_id or v_saved.import_job_id<>p_import_job_id
      or v_saved.validation_hash<>p_expected_validation_hash or v_saved.revision<>p_expected_revision+1 then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('receiptId',v_saved.id,'revision',v_saved.revision,'recordedAt',v_saved.recorded_at);
  end if;

  if v_claim.revision<>p_expected_revision then
    raise exception using errcode='40001',message='ASSISTED_VALIDATION_REVISION_CHANGED';
  end if;
  if not exists(select 1 from private.enterprise_assessments a join public.organizations o on o.id=p_organization_id
    where a.id=p_assessment_id and a.status='validation_handoff' and a.expires_at>now()
      and o.status in ('trial','active')) then
    raise exception using errcode='55000',message='ASSISTED_ASSESSMENT_UNAVAILABLE';
  end if;
  perform 1 from public.import_jobs j where j.id=p_import_job_id and j.organization_id=p_organization_id
    and j.status='ready' and j.validation_hash=p_expected_validation_hash for share;
  if not found then
    raise exception using errcode='55000',message='ASSISTED_IMPORT_VALIDATION_CHANGED';
  end if;

  insert into private.assisted_validation_receipts(assessment_id,organization_id,import_job_id,validation_hash,
    revision,recorded_by,operation_key)
  values(p_assessment_id,p_organization_id,p_import_job_id,p_expected_validation_hash,p_expected_revision+1,
    auth.uid(),p_operation_key)
  returning * into v_saved;
  update private.assisted_workspace_claims set revision=v_saved.revision where assessment_id=p_assessment_id;

  v_response:=jsonb_build_object('receiptId',v_saved.id,'revision',v_saved.revision,'recordedAt',v_saved.recorded_at);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,
    resource_id,correlation_id,after_data)
  values(p_organization_id,auth.uid(),'user','assisted_implementation.validation_recorded',
    'assisted_implementation',p_assessment_id,p_operation_key,
    v_response||jsonb_build_object('importJobId',v_saved.import_job_id,'validationHash',v_saved.validation_hash));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,'assisted_implementation.validation_recorded','assisted_implementation',
    p_assessment_id,p_operation_key,v_response);
  return v_response;
end;
$$;
revoke all on function public.record_assisted_import_validation(uuid,uuid,integer,uuid,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.record_assisted_import_validation(uuid,uuid,integer,uuid,text,uuid) to authenticated;

-- Platform reviewers see the milestone only. Tenant identity, import IDs,
-- source data, and document storage remain within the workspace.
create function public.get_assessment_workspace_progress(p_assessment_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_actor private.platform_actors%rowtype:=private.enterprise_assessment_actor();
  v_result jsonb;
begin
  select jsonb_build_object('claimedAt',c.claimed_at,'validationRecordedAt',r.recorded_at,
    'validationCurrent',case when r.id is not null then j.status='ready' and j.validation_hash is not distinct from r.validation_hash end
  ) into v_result
  from private.enterprise_assessments a
  left join private.assisted_workspace_claims c on c.assessment_id=a.id
  left join private.assisted_validation_receipts r on r.assessment_id=c.assessment_id
    and r.organization_id=c.organization_id and r.revision=c.revision
  left join public.import_jobs j on j.id=r.import_job_id and j.organization_id=r.organization_id
  where a.id=p_assessment_id and (v_actor.platform_role='platform_admin' or a.assigned_actor_id=v_actor.id);
  if not found then
    raise exception using errcode='P0002',message='ASSESSMENT_NOT_FOUND';
  end if;
  return v_result;
end;
$$;
revoke all on function public.get_assessment_workspace_progress(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_assessment_workspace_progress(uuid) to authenticated;

commit;
