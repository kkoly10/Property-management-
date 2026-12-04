begin;

create sequence private.worker_fair_claim_turn;
create table private.worker_fair_workspace_turns (
  lane text not null check (lane in ('document-scans','notification:in_app','notification:email',
    'notification:sms','notification:whatsapp','notification:push')),
  workspace_key text not null check (workspace_key='system' or workspace_key ~ '^[0-9a-f-]{36}$'),
  claim_turn bigint not null default nextval('private.worker_fair_claim_turn'),
  primary key (lane,workspace_key,claim_turn)
);
alter table private.worker_fair_workspace_turns enable row level security;
revoke all on private.worker_fair_workspace_turns from public,anon,authenticated,service_role;
revoke all on sequence private.worker_fair_claim_turn from public,anon,authenticated,service_role;

-- Local qualification uses the DB owner's Unix socket and explicitly assumes the service role.
-- The application, scheduled workers, and PostgREST use the existing FIFO entry points.
create function private.require_local_worker_fair_claim()
returns void language plpgsql stable set search_path='' as $$
begin
  if session_user<>'postgres' or inet_server_addr() is not null
    or current_setting('role',true) is distinct from 'service_role'
    or current_setting('crecy.worker_fairness_test',true) is distinct from 'on' then
    raise exception using errcode='42501',message='WORKER_FAIRNESS_LOCAL_ONLY';
  end if;
end;
$$;
revoke all on function private.require_local_worker_fair_claim() from public,anon,authenticated,service_role;

-- Selection and claiming use the same exact quarantine binding for the scan candidate.
create view private.worker_fair_ready_scans as
select q.id,q.organization_id,q.available_at,q.created_at,q.document_version_id
from private.document_scan_jobs q
join public.document_versions v on v.id=q.document_version_id and v.organization_id=q.organization_id
  and v.storage_bucket=q.storage_bucket and v.storage_path=q.storage_path and lower(v.sha256_hex)=q.expected_sha256_hex
where q.status='queued' and q.available_at<=now() and v.upload_status='quarantined';
revoke all on private.worker_fair_ready_scans from public,anon,authenticated,service_role;

create function private.claim_worker_fair_scan(p_organization_id uuid,p_worker_run_id text)
returns jsonb language plpgsql set search_path='' as $$
declare
  v_scan private.document_scan_jobs%rowtype;
  v_id uuid;
begin
  select ready.id into v_id
  from private.worker_fair_ready_scans ready
  where ready.organization_id=p_organization_id
  order by ready.available_at,ready.created_at,ready.id
  limit 1 for update skip locked;
  if not found then return null; end if;

  update private.document_scan_jobs set status='scanning',attempts=attempts+1,claimed_at=now(),worker_run_id=p_worker_run_id
  where id=v_id returning * into strict v_scan;
  update public.document_versions set upload_status='scanning' where id=v_scan.document_version_id;

  return jsonb_build_object('documentScanJobId',v_scan.id,'organizationId',v_scan.organization_id,
    'documentVersionId',v_scan.document_version_id,'storageBucket',v_scan.storage_bucket,'storagePath',v_scan.storage_path,
    'expectedSha256Hex',v_scan.expected_sha256_hex,'attempt',v_scan.attempts,'maxAttempts',v_scan.max_attempts);
end;
$$;
revoke all on function private.claim_worker_fair_scan(uuid,text) from public,anon,authenticated,service_role;

create function private.claim_worker_fair_batch(p_lane text,p_channel text,p_limit integer,p_worker_run_id text)
returns jsonb language plpgsql set search_path='' as $$
declare
  v_workspace record;
  v_jobs jsonb:='[]'::jsonb;
  v_job jsonb;
  v_exact jsonb;
  v_notification_id uuid;
  v_suppressed integer:=0;
  v_progress boolean;
  v_result jsonb;
begin
  perform private.require_local_worker_fair_claim();
  if p_channel is not null and p_channel not in ('in_app','email','sms','whatsapp','push') then
    raise exception using errcode='23514',message='INVALID_NOTIFICATION_CHANNEL';
  end if;
  if p_limit is null or p_limit<1 or p_limit>(case when p_channel is null then 100 else 200 end) then
    raise exception using errcode='23514',message=case when p_channel is null then 'INVALID_SCAN_BATCH_SIZE' else 'INVALID_NOTIFICATION_BATCH_SIZE' end;
  end if;
  if p_worker_run_id is null or length(trim(p_worker_run_id)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_WORKER_RUN_ID';
  end if;

  while jsonb_array_length(v_jobs)<p_limit loop
    v_progress:=false;
    for v_workspace in
      with ready as (
        select j.id,j.organization_id,j.available_at,j.created_at from private.notification_jobs j
        where p_channel is not null and j.channel=p_channel and j.status='queued' and j.available_at<=now()
        union all
        select s.id,s.organization_id,s.available_at,s.created_at from private.worker_fair_ready_scans s where p_channel is null
      ), heads as (
        select distinct on (r.organization_id) r.*,coalesce(r.organization_id::text,'system') as workspace_key
        from ready r order by r.organization_id,r.available_at,r.created_at,r.id
      )
      select h.organization_id,h.workspace_key from heads h
      left join lateral (
        select t.claim_turn from private.worker_fair_workspace_turns t where t.lane=p_lane and t.workspace_key=h.workspace_key
        order by t.claim_turn desc limit 1
      ) last on true
      order by last.claim_turn nulls first,h.available_at,h.created_at,h.id
    loop
      if p_channel is null then
        v_job:=private.claim_worker_fair_scan(v_workspace.organization_id,p_worker_run_id);
      else
        select j.id into v_notification_id from private.notification_jobs j
        where j.channel=p_channel and j.organization_id is not distinct from v_workspace.organization_id
          and j.status='queued' and j.available_at<=now()
        order by j.available_at,j.created_at,j.id limit 1 for update skip locked;
        if not found then continue; end if;

        -- The exact guarded path owns recipient authority and preference cancellations.
        v_exact:=private.claim_notification_job_batch(p_channel,1,p_worker_run_id,v_notification_id,true);
        v_suppressed:=v_suppressed+coalesce((v_exact->>'suppressed')::integer,0);
        v_job:=v_exact->'jobs'->0;
        if v_job is null and exists(select 1 from private.notification_jobs j where j.id=v_notification_id and j.status='canceled') then
          v_progress:=true;
          exit;
        end if;
      end if;
      if v_job is null then continue; end if;

      -- Append the turn with the claim. A concurrent worker can still claim unlocked jobs in this workspace.
      insert into private.worker_fair_workspace_turns(lane,workspace_key) values (p_lane,v_workspace.workspace_key);
      v_jobs:=v_jobs||jsonb_build_array(v_job);
      v_progress:=true;
      exit;
    end loop;
    if not v_progress then exit; end if;
  end loop;
  v_result:=jsonb_build_object('workerRunId',p_worker_run_id,'claimed',jsonb_array_length(v_jobs),'jobs',v_jobs);
  return case when p_channel is null then v_result
    else v_result||jsonb_build_object('channel',p_channel,'suppressed',v_suppressed) end;
end;
$$;
revoke all on function private.claim_worker_fair_batch(text,text,integer,text) from public,anon,authenticated,service_role;

create function public.claim_local_fair_notification_jobs(p_channel text,p_limit integer,p_worker_run_id text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if p_channel is null then raise exception using errcode='23514',message='INVALID_NOTIFICATION_CHANNEL'; end if;
  return private.claim_worker_fair_batch('notification:'||p_channel,p_channel,p_limit,p_worker_run_id);
end;
$$;
revoke all on function public.claim_local_fair_notification_jobs(text,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.claim_local_fair_notification_jobs(text,integer,text) to service_role;

create function public.claim_local_fair_document_scan_jobs(p_limit integer,p_worker_run_id text)
returns jsonb language sql security definer set search_path='' as $$
  select private.claim_worker_fair_batch('document-scans',null,p_limit,p_worker_run_id);
$$;
revoke all on function public.claim_local_fair_document_scan_jobs(integer,text) from public,anon,authenticated,service_role;
grant execute on function public.claim_local_fair_document_scan_jobs(integer,text) to service_role;

commit;
