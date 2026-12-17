begin;

-- The scheduled notifications route drains email. Keep the legacy all-channel
-- aggregates and add a separate measurement for the queue this worker handles.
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
    'scheduledEmail',(
      select jsonb_build_object(
        'readyCount',count(*) filter(where j.status='queued'),
        'oldestReadyAt',min(j.available_at) filter(where j.status='queued'),
        'failedCount',count(*) filter(where j.status in ('failed','dead_letter'))
      )
      from private.notification_jobs j
      where j.channel='email'
        and (j.status in ('failed','dead_letter') or (j.status='queued' and j.available_at<=now()))
    ),
    'oldestDueScanAt',(select min(j.available_at) from private.document_scan_jobs j
      where j.status='queued' and j.available_at<=now()),
    'restrictedEvidenceScans',(
      select jsonb_build_object('readyCount',count(*),
        'oldestReadyAt',min(case when f.status='scanning' then f.claim_until else f.next_scan_at end))
      from private.rental_application_evidence_files f
      join private.rental_application_evidence_packets e
        on e.application_id=f.application_id and e.organization_id=f.organization_id
      join private.rental_application_evidence_policies p on p.id=e.policy_id and p.enabled
      join public.organizations o on o.id=e.organization_id and o.status in ('trial','active')
      join private.workspace_work_admission a on a.organization_id=f.organization_id and a.allows_new_work
      where e.status in ('draft','changes_requested')
        and ((f.status='quarantined' and f.next_scan_at<=now())
          or (f.status='scanning' and f.claim_until<=now()))
    )
  ) into v_runtime;
  return v_overview || jsonb_build_object(
    'generatedAt',clock_timestamp(),
    'operations',(v_overview->'operations') || jsonb_build_object('runtime',v_runtime)
  );
end;
$$;

commit;
