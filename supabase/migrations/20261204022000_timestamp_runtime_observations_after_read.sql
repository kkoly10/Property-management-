begin;

-- The business report's transaction timestamp can precede a heartbeat committed
-- while the report is being assembled. Finish the observation on the database
-- clock after capturing the scheduler rows.
create or replace function public.platform_business_overview_with_runtime()
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_overview jsonb;
  v_runtime jsonb;
begin
  v_overview:=public.platform_business_overview();
  select jsonb_build_object(
    'heartbeats',(select coalesce(jsonb_object_agg(h.job,jsonb_build_object(
      'startedAt',h.started_at,'finishedAt',h.finished_at,'status',h.status,
      'deploymentRevision',h.deployment_revision,'deploymentId',h.deployment_id
    )),'{}'::jsonb) from private.runtime_heartbeats h),
    'oldestDueNotificationAt',(select min(j.available_at) from private.notification_jobs j
      where j.status='queued' and j.available_at<=now()),
    'oldestDueScanAt',(select min(j.available_at) from private.document_scan_jobs j
      where j.status='queued' and j.available_at<=now())
  ) into v_runtime;
  return v_overview || jsonb_build_object(
    'generatedAt',clock_timestamp(),
    'operations',(v_overview->'operations') || jsonb_build_object('runtime',v_runtime)
  );
end;
$$;

commit;
