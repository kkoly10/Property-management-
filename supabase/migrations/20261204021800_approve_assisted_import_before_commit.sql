begin;

create table private.assisted_import_stage_actions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  assessment_id uuid not null,
  import_job_id uuid not null,
  version integer not null check (version>0),
  state text not null check (state in ('held','approved','canceled')),
  proof_hash text not null check (proof_hash ~ '^[0-9a-f]{64}$'),
  proof jsonb not null,
  recorded_by uuid not null references auth.users(id) on delete restrict,
  operation_key uuid not null,
  recorded_at timestamptz not null default statement_timestamp(),
  unique (organization_id,import_job_id,version),
  unique (organization_id,recorded_by,operation_key),
  foreign key (assessment_id,organization_id)
    references private.assisted_workspace_claims(assessment_id,organization_id) on delete restrict,
  foreign key (organization_id,import_job_id) references public.import_jobs(organization_id,id) on delete restrict
);
alter table private.assisted_import_stage_actions enable row level security;
revoke all on private.assisted_import_stage_actions from public,anon,authenticated,service_role;

-- Pin the existing validation and clean source without copying any source rows or storage paths.
create function private.assisted_import_stage_proof(p_organization_id uuid,p_import_job_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('assessmentId',c.assessment_id,'revision',c.revision,'validationReceiptId',r.id,
    'organizationId',j.organization_id,'importJobId',j.id,'importType',j.import_type,
    'validationHash',j.validation_hash,'validatedAt',to_char(j.validated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'sourceVersionId',dv.id,'sourceSha256',lower(dv.sha256_hex))
  from public.import_jobs j
  join public.organizations o on o.id=j.organization_id and o.status in ('trial','active')
  join private.assisted_workspace_claims c on c.organization_id=j.organization_id
  join private.enterprise_assessments a on a.id=c.assessment_id and a.status='validation_handoff' and a.expires_at>now()
  join private.assisted_validation_receipts r on r.organization_id=c.organization_id and r.assessment_id=c.assessment_id
    and r.revision=c.revision and r.import_job_id=j.id and r.validation_hash=j.validation_hash
  join public.documents d on d.organization_id=j.organization_id and d.id=j.source_document_id and d.status='active'
  join public.document_versions dv on dv.organization_id=d.organization_id and dv.document_id=d.id
    and dv.id=j.source_document_version_id and dv.upload_status='clean' and dv.storage_bucket='private-documents'
  where j.organization_id=p_organization_id and j.id=p_import_job_id and j.status='ready' and j.validated_at is not null
    and j.import_type in ('portfolio','residents','leases','opening_balances','combined');
$$;
revoke all on function private.assisted_import_stage_proof(uuid,uuid) from public,anon,authenticated,service_role;

create function private.assisted_import_stage_digest(p_proof jsonb)
returns text language sql immutable strict set search_path='' as $$
  select encode(sha256(convert_to(p_proof::text,'UTF8')),'hex');
$$;
revoke all on function private.assisted_import_stage_digest(jsonb) from public,anon,authenticated,service_role;

-- The caller already holds the exact job lock. Validation may reach the case
-- first, so fail retryably instead of waiting while that writer needs the job.
create function private.lock_assisted_import_stage_proof(p_organization_id uuid,p_import_job_id uuid)
returns jsonb language plpgsql set search_path='' as $$
begin
  perform 1 from private.assisted_workspace_claims c
    join private.enterprise_assessments a on a.id=c.assessment_id
    where c.organization_id=p_organization_id for share of c,a nowait;
  perform 1 from public.import_jobs j
    join public.document_versions dv on dv.organization_id=j.organization_id and dv.id=j.source_document_version_id
    join public.documents d on d.organization_id=j.organization_id and d.id=j.source_document_id and d.id=dv.document_id
    where j.organization_id=p_organization_id and j.id=p_import_job_id for share of d,dv nowait;
  return private.assisted_import_stage_proof(p_organization_id,p_import_job_id);
exception when lock_not_available then
  raise exception using errcode='55P03',message='ASSISTED_IMPORT_STAGE_BUSY';
end;
$$;
revoke all on function private.lock_assisted_import_stage_proof(uuid,uuid) from public,anon,authenticated,service_role;

create function public.get_assisted_import_stage(p_organization_id uuid,p_import_job_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_status public.import_status;
  v_stage private.assisted_import_stage_actions%rowtype;
  v_proof jsonb;
  v_digest text;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  select j.status into v_status from public.import_jobs j where j.organization_id=p_organization_id and j.id=p_import_job_id;
  if not found then return null; end if;
  select s.* into v_stage from private.assisted_import_stage_actions s
    where s.organization_id=p_organization_id and s.import_job_id=p_import_job_id order by s.version desc limit 1;
  v_proof:=private.assisted_import_stage_proof(p_organization_id,p_import_job_id);
  v_digest:=private.assisted_import_stage_digest(v_proof);
  return jsonb_build_object('importStatus',v_status,
    'proof',v_proof||jsonb_build_object('proofHash',v_digest),
    'latest',case when v_stage.id is not null then jsonb_build_object(
      'actionId',v_stage.id,'version',v_stage.version,'state',v_stage.state,'proofHash',v_stage.proof_hash,
      'current',v_stage.proof_hash is not distinct from v_digest,'recordedAt',v_stage.recorded_at) end);
end;
$$;
revoke all on function public.get_assisted_import_stage(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_assisted_import_stage(uuid,uuid) to authenticated;

create function public.record_assisted_import_stage(
  p_organization_id uuid,p_assessment_id uuid,p_import_job_id uuid,p_expected_version integer,
  p_expected_proof_hash text,p_state text,p_confirmed boolean,p_operation_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_job public.import_jobs%rowtype;
  v_latest private.assisted_import_stage_actions%rowtype;
  v_saved private.assisted_import_stage_actions%rowtype;
  v_proof jsonb;
  v_response jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_assessment_id is null or p_import_job_id is null or p_operation_key is null or p_confirmed is distinct from true
    or p_expected_version is null or p_expected_version not between 0 and 999999999
    or coalesce(p_expected_proof_hash,'') !~ '^[0-9a-f]{64}$'
    or coalesce(p_state,'') not in ('held','approved','canceled') then
    raise exception using errcode='22023',message='INVALID_ASSISTED_IMPORT_STAGE';
  end if;
  select j.* into v_job from public.import_jobs j where j.organization_id=p_organization_id and j.id=p_import_job_id for update;
  if not found then raise exception using errcode='42501',message='ASSISTED_IMPORT_STAGE_UNAVAILABLE'; end if;

  select s.* into v_saved from private.assisted_import_stage_actions s where s.organization_id=p_organization_id
    and s.recorded_by=(select auth.uid()) and s.operation_key=p_operation_key;
  if found then
    if v_saved.import_job_id<>p_import_job_id or v_saved.assessment_id<>p_assessment_id or v_saved.version<>p_expected_version+1
      or v_saved.proof_hash<>p_expected_proof_hash or v_saved.state<>p_state then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('actionId',v_saved.id,'version',v_saved.version,'state',v_saved.state,'recordedAt',v_saved.recorded_at);
  end if;

  select s.* into v_latest from private.assisted_import_stage_actions s
    where s.organization_id=p_organization_id and s.import_job_id=p_import_job_id order by s.version desc limit 1;
  if coalesce(v_latest.version,0)<>p_expected_version then
    raise exception using errcode='40001',message='ASSISTED_IMPORT_STAGE_VERSION_CHANGED';
  end if;
  if p_state='canceled' then
    if v_latest.assessment_id is distinct from p_assessment_id or v_latest.state not in ('held','approved')
      or v_latest.proof_hash<>p_expected_proof_hash or v_job.status in ('committing','completed','canceled') then
      raise exception using errcode='55000',message='ASSISTED_IMPORT_STAGE_UNAVAILABLE';
    end if;
    v_proof:=v_latest.proof;
    update public.import_jobs set status='canceled' where organization_id=p_organization_id and id=p_import_job_id;
  else
    perform private.require_workspace_new_work(p_organization_id);
    v_proof:=private.lock_assisted_import_stage_proof(p_organization_id,p_import_job_id);
    if v_proof->>'assessmentId' is distinct from p_assessment_id::text
      or private.assisted_import_stage_digest(v_proof) is distinct from p_expected_proof_hash then
      raise exception using errcode='55000',message='ASSISTED_IMPORT_STAGE_PROOF_CHANGED';
    end if;
    if (p_state='approved' and (v_latest.state is distinct from 'held' or v_latest.proof_hash<>p_expected_proof_hash))
      or (p_state='held' and v_latest.proof_hash=p_expected_proof_hash) then
      raise exception using errcode='55000',message='ASSISTED_IMPORT_STAGE_UNAVAILABLE';
    end if;
  end if;

  insert into private.assisted_import_stage_actions(organization_id,assessment_id,import_job_id,version,
    state,proof_hash,proof,recorded_by,operation_key)
  values(p_organization_id,p_assessment_id,p_import_job_id,p_expected_version+1,p_state,
    p_expected_proof_hash,v_proof,auth.uid(),p_operation_key) returning * into v_saved;
  v_response:=jsonb_build_object('actionId',v_saved.id,'version',v_saved.version,'state',v_saved.state,'recordedAt',v_saved.recorded_at);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values(p_organization_id,auth.uid(),'user','assisted_implementation.import_stage_recorded','assisted_implementation',
    p_assessment_id,p_operation_key,v_response||jsonb_build_object('importJobId',p_import_job_id,'proofHash',p_expected_proof_hash));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,'assisted_implementation.import_stage_recorded','assisted_implementation',p_assessment_id,p_operation_key,v_response);
  return v_response;
end;
$$;
revoke all on function public.record_assisted_import_stage(uuid,uuid,uuid,integer,text,text,boolean,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.record_assisted_import_stage(uuid,uuid,uuid,integer,text,text,boolean,uuid) to authenticated;

create function private.require_assisted_import_precommit(p_organization_id uuid,p_import_job_id uuid)
returns void language plpgsql set search_path='' as $$
declare v_latest private.assisted_import_stage_actions%rowtype;
begin
  select s.* into v_latest from private.assisted_import_stage_actions s
    where s.organization_id=p_organization_id and s.import_job_id=p_import_job_id order by s.version desc limit 1;
  if not found then return; end if;
  if v_latest.state<>'approved' then
    raise exception using errcode='55000',message='ASSISTED_IMPORT_APPROVAL_REQUIRED';
  end if;
  if private.assisted_import_stage_digest(private.lock_assisted_import_stage_proof(p_organization_id,p_import_job_id))
    is distinct from v_latest.proof_hash then
    raise exception using errcode='55000',message='ASSISTED_IMPORT_STAGE_PROOF_CHANGED';
  end if;
end;
$$;
revoke all on function private.require_assisted_import_precommit(uuid,uuid) from public,anon,authenticated,service_role;

-- Guard all current commit commands before the failure handler so a rejected
-- approval preserves the ready job and its validation. Completed replays return earlier.
do $migration$
declare
  v_signature regprocedure;
  v_definition text;
  v_anchor text:='  perform private.require_workspace_new_work(v_job.organization_id);';
begin
  foreach v_signature in array array[
    'public.commit_portfolio_import(uuid,text)'::regprocedure,
    'public.commit_occupied_import(uuid,text)'::regprocedure,
    'public.commit_combined_import(uuid,text)'::regprocedure,
    'public.commit_resident_import(uuid,text)'::regprocedure,
    'public.commit_opening_balance_import(uuid,text)'::regprocedure
  ] loop
    v_definition:=pg_get_functiondef(v_signature);
    if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
      raise exception 'Assisted import approval could not match the admission fence for %',v_signature;
    end if;
    execute replace(v_definition,v_anchor,v_anchor||E'\n  perform private.require_assisted_import_precommit(v_job.organization_id,p_import_job_id);');
  end loop;
end;
$migration$;

commit;
