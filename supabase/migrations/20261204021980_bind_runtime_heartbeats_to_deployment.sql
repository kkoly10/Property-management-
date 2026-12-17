begin;

alter table private.runtime_heartbeats
  add column deployment_revision text check (deployment_revision ~ '^[a-f0-9]{40}$|^[a-f0-9]{64}$'),
  add column deployment_id text check (deployment_id ~ '^dpl_[A-Za-z0-9]{8,80}$');

create function public.record_runtime_deployment_heartbeat(
  p_job text,p_started_at timestamptz,p_status integer,p_deployment_revision text,p_deployment_id text
)
returns void language sql security definer set search_path='' as $$
  insert into private.runtime_heartbeats as h (job,started_at,finished_at,status,deployment_revision,deployment_id)
  values(p_job,p_started_at,clock_timestamp(),p_status,p_deployment_revision,p_deployment_id)
  on conflict (job) do update
  set started_at=excluded.started_at,finished_at=excluded.finished_at,status=excluded.status,
      deployment_revision=excluded.deployment_revision,deployment_id=excluded.deployment_id
  where excluded.started_at>h.started_at;
$$;
revoke all on function public.record_runtime_deployment_heartbeat(text,timestamptz,integer,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.record_runtime_deployment_heartbeat(text,timestamptz,integer,text,text) to service_role;

-- A later invocation from a legacy caller carries no deployment provenance.
create or replace function public.record_runtime_heartbeat(p_job text,p_started_at timestamptz,p_status integer)
returns void language sql security definer set search_path='' as $$
  select public.record_runtime_deployment_heartbeat(p_job,p_started_at,p_status,null,null);
$$;

do $$
declare
  definition text:=pg_get_functiondef('public.platform_business_overview_with_runtime()'::regprocedure);
  heartbeat constant text:='''startedAt'', h.started_at, ''finishedAt'', h.finished_at, ''status'', h.status';
begin
  if strpos(definition,heartbeat)=0 then raise exception 'PLATFORM_RUNTIME_HEARTBEAT_PROJECTION_CHANGED'; end if;
  execute replace(definition,heartbeat,heartbeat||','||chr(10)||
    '      ''deploymentRevision'', h.deployment_revision, ''deploymentId'', h.deployment_id');
end;
$$;

commit;
