begin;

create table private.import_job_cancellations (
  organization_id uuid not null,
  import_job_id uuid primary key,
  canceled_by uuid not null references auth.users(id) on delete restrict,
  operation_key uuid not null,
  reviewed_revision text not null check (reviewed_revision ~ '^[0-9a-f]{64}$'),
  prior_status public.import_status not null check (prior_status in ('uploaded','mapping','validating','ready','failed')),
  canceled_at timestamptz not null default clock_timestamp(),
  unique (organization_id,canceled_by,operation_key),
  foreign key (organization_id,import_job_id) references public.import_jobs(organization_id,id) on delete restrict
);
alter table private.import_job_cancellations enable row level security;
revoke all on private.import_job_cancellations from public,anon,authenticated,service_role;

-- Before a main import row is written, the newer staging receipt also changes
-- its authority to commit or cancel. Advance the same already locked row so a
-- long-running transaction cannot use a snapshot from before that change.
create function private.touch_assisted_import_stage_job()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.import_jobs j set status=j.status where j.organization_id=new.organization_id and j.id=new.import_job_id;
  return new;
end;
$$;
revoke all on function private.touch_assisted_import_stage_job() from public,anon,authenticated,service_role;
create trigger touch_assisted_import_stage_job after insert on private.assisted_import_stage_actions
  for each row when (new.state in ('held','approved')) execute function private.touch_assisted_import_stage_job();

create function private.import_job_cancellation_revision(p_job public.import_jobs)
returns text language sql stable strict set search_path='' as $$
  select encode(sha256(convert_to(jsonb_build_array(p_job.organization_id,p_job.id,p_job.import_type,p_job.status,
    p_job.source_document_id,p_job.source_document_version_id,p_job.validation_hash,extract(epoch from p_job.validated_at),
    p_job.mapping,p_job.summary,p_job.error_message)::text,'UTF8')),'hex')
$$;
revoke all on function private.import_job_cancellation_revision(public.import_jobs) from public,anon,authenticated,service_role;

create function public.get_import_job_cancellation(p_organization_id uuid,p_import_job_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_job public.import_jobs%rowtype;
  v_receipt private.import_job_cancellations%rowtype;
  v_assisted boolean;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  select j.* into v_job from public.import_jobs j where j.organization_id=p_organization_id and j.id=p_import_job_id;
  if not found then return null; end if;
  select c.* into v_receipt from private.import_job_cancellations c where c.organization_id=p_organization_id and c.import_job_id=p_import_job_id;
  select exists(select 1 from private.assisted_import_stage_actions s
    where s.organization_id=p_organization_id and s.import_job_id=p_import_job_id) into v_assisted;
  return jsonb_build_object('status',v_job.status,'assisted',v_assisted,'canceledAt',v_receipt.canceled_at,
    'revision',case when v_job.status in ('uploaded','mapping','validating','ready','failed') and not v_assisted
      and v_job.committed_at is null then private.import_job_cancellation_revision(v_job) end);
end;
$$;
revoke all on function public.get_import_job_cancellation(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_import_job_cancellation(uuid,uuid) to authenticated;

create function public.cancel_import_job(
  p_organization_id uuid,p_import_job_id uuid,p_expected_revision text,p_confirmed boolean,p_operation_key uuid
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_job public.import_jobs%rowtype;
  v_receipt private.import_job_cancellations%rowtype;
  v_response jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_import_job_id is null or p_operation_key is null or p_confirmed is distinct from true
    or coalesce(p_expected_revision,'')!~'^[0-9a-f]{64}$' then
    raise exception using errcode='22023',message='IMPORT_CANCELLATION_CONFIRMATION_REQUIRED';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',p_organization_id,v_actor,'CancelImportJob',p_operation_key),0));
  select j.* into v_job from public.import_jobs j where j.organization_id=p_organization_id and j.id=p_import_job_id for no key update;
  if not found then raise exception using errcode='P0002',message='IMPORT_NOT_FOUND'; end if;
  perform 1 from public.organization_memberships m where m.organization_id=p_organization_id
    and m.user_id=v_actor and m.role_code='org_owner' and m.status='active' and m.starts_at<=clock_timestamp()
    and (m.ends_at is null or m.ends_at>clock_timestamp()) for share;
  if not found then raise exception using errcode='42501',message='WORKSPACE_OWNER_REQUIRED'; end if;
  perform private.require_workspace_closure_owner(p_organization_id);

  select c.* into v_receipt from private.import_job_cancellations c
    where c.organization_id=p_organization_id and c.canceled_by=v_actor and c.operation_key=p_operation_key;
  if found then
    if v_receipt.import_job_id<>p_import_job_id or v_receipt.reviewed_revision<>p_expected_revision then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('importJobId',v_receipt.import_job_id,'status','canceled','canceledAt',v_receipt.canceled_at);
  end if;

  if v_job.status not in ('uploaded','mapping','validating','ready','failed') or v_job.committed_at is not null then
    raise exception using errcode='55000',message='IMPORT_CANCELLATION_UNAVAILABLE';
  end if;
  if exists(select 1 from private.assisted_import_stage_actions s
    where s.organization_id=p_organization_id and s.import_job_id=p_import_job_id) then
    raise exception using errcode='55000',message='IMPORT_CANCELLATION_ASSISTED';
  end if;
  if private.import_job_cancellation_revision(v_job) is distinct from p_expected_revision then
    raise exception using errcode='40001',message='IMPORT_CANCELLATION_REVISION_CHANGED';
  end if;

  -- This terminal operation resolves an existing obligation and intentionally
  -- remains available after workspace intake has stopped.
  update public.import_jobs set status='canceled' where organization_id=p_organization_id and id=p_import_job_id;
  insert into private.import_job_cancellations(organization_id,import_job_id,canceled_by,operation_key,reviewed_revision,prior_status)
    values(p_organization_id,p_import_job_id,v_actor,p_operation_key,p_expected_revision,v_job.status) returning * into v_receipt;
  v_response:=jsonb_build_object('importJobId',p_import_job_id,'status','canceled','canceledAt',v_receipt.canceled_at);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values(p_organization_id,v_actor,'user','import.canceled','import_job',p_import_job_id,p_operation_key,
    v_response||jsonb_build_object('priorStatus',v_job.status));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,'import.canceled','import_job',p_import_job_id,p_operation_key,v_response);
  return v_response;
end;
$$;
revoke all on function public.cancel_import_job(uuid,uuid,text,boolean,uuid) from public,anon,authenticated,service_role;
grant execute on function public.cancel_import_job(uuid,uuid,text,boolean,uuid) to authenticated;

commit;
