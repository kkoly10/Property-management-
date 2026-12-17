begin;

create function private.require_workspace_new_work(p_organization_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not private.lock_workspace_open_for_new_work(p_organization_id) then
    raise exception using errcode='55000',message='WORKSPACE_NEW_WORK_UNAVAILABLE';
  end if;
end;
$$;
revoke all on function private.require_workspace_new_work(uuid) from public,anon,authenticated,service_role;

create function private.fence_workspace_new_work()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform private.require_workspace_new_work(new.organization_id);
  return new;
end;
$$;
revoke all on function private.fence_workspace_new_work() from public,anon,authenticated,service_role;

-- Gate the records themselves so a different authenticated command, import,
-- or direct service insert cannot bypass the same admission decision.
create trigger fence_workspace_property_creation before insert on public.properties
  for each row execute function private.fence_workspace_new_work();
create trigger fence_workspace_building_creation before insert on public.buildings
  for each row execute function private.fence_workspace_new_work();
create trigger fence_workspace_unit_creation before insert on public.units
  for each row execute function private.fence_workspace_new_work();
create trigger fence_workspace_property_reactivation before update of status,archived_at on public.properties
  for each row when ((new.status='active' and old.status is distinct from new.status)
    or (old.status='archived' and new.status<>'archived')
    or (old.archived_at is not null and new.archived_at is null))
  execute function private.fence_workspace_new_work();
create trigger fence_workspace_unit_reactivation before update of operational_status,archived_at on public.units
  for each row when ((new.operational_status='active' and old.operational_status is distinct from new.operational_status)
    or (old.operational_status='retired' and new.operational_status<>'retired')
    or (old.archived_at is not null and new.archived_at is null))
  execute function private.fence_workspace_new_work();

create trigger fence_workspace_lease_creation before insert on public.leases
  for each row execute function private.fence_workspace_new_work();
create trigger fence_workspace_lease_admission before update of status on public.leases
  for each row when (new.status in ('recorded','active') and old.status is distinct from new.status)
  execute function private.fence_workspace_new_work();
create trigger fence_workspace_tenancy_creation before insert on public.tenancies
  for each row execute function private.fence_workspace_new_work();
create trigger fence_workspace_agreement_issue before insert on private.rental_agreements
  for each row when (new.status='open') execute function private.fence_workspace_new_work();

create trigger fence_workspace_import_intake before insert on public.import_jobs
  for each row execute function private.fence_workspace_new_work();
create trigger fence_workspace_import_commit before update of status on public.import_jobs
  for each row when (new.status='committing' and old.status is distinct from new.status)
  execute function private.fence_workspace_new_work();

-- The established commands lock their exact job, then serialize imports by
-- workspace. NO KEY UPDATE preserves that serialization and allows child FK
-- checks from admitted operations to finish while closure waits on the marker.
-- Check admission before the existing import-failure handler so closing does
-- not rewrite a ready job as failed. Completed receipt replays return earlier.
do $migration$
declare
  v_signature regprocedure;
  v_definition text;
  v_before text := E'  begin\n    perform 1 from public.organizations o where o.id=v_job.organization_id for update;\n    update public.import_jobs j set status=''committing'' where j.id=p_import_job_id;';
  v_after text := E'  perform 1 from public.organizations o where o.id=v_job.organization_id for no key update;\n  perform private.require_workspace_new_work(v_job.organization_id);\n\n  begin\n    update public.import_jobs j set status=''committing'' where j.id=p_import_job_id;';
  v_unit_subscription text := E'  select s.plan_code into v_plan_code\n  from public.organization_subscriptions s';
  v_stage_unit_lock text := E'  ) order by u.id for update;\n  perform 1 from public.tenancies';
begin
  foreach v_signature in array array[
    'public.commit_portfolio_import(uuid,text)'::regprocedure,
    'public.commit_occupied_import(uuid,text)'::regprocedure,
    'public.commit_combined_import(uuid,text)'::regprocedure,
    'public.commit_resident_import(uuid,text)'::regprocedure,
    'public.commit_opening_balance_import(uuid,text)'::regprocedure
  ] loop
    v_definition:=pg_get_functiondef(v_signature);
    if length(v_definition)-length(replace(v_definition,v_before,''))<>length(v_before) then
      raise exception 'Workspace import admission could not match the command body for %',v_signature;
    end if;
    execute replace(v_definition,v_before,v_after);
  end loop;

  -- Direct inventory triggers take the marker before consulting billing.
  -- Take it on the same side of the subscription lock in the unit command.
  v_definition:=pg_get_functiondef('public.create_unit(uuid,uuid,uuid,text,text,numeric,numeric,integer,text)'::regprocedure);
  if length(v_definition)-length(replace(v_definition,v_unit_subscription,''))<>length(v_unit_subscription) then
    raise exception 'Workspace unit admission could not match the subscription lock';
  end if;
  execute replace(v_definition,v_unit_subscription,
    E'  perform private.require_workspace_new_work(p_organization_id);\n\n'||v_unit_subscription);

  -- A tenancy or signing request can already hold the unit when its insert
  -- reaches the admission trigger. An owner stage that holds a shared marker
  -- must yield to that unit writer instead of queuing behind it.
  v_definition:=pg_get_functiondef('public.record_assisted_possession_stage(uuid,uuid,uuid,uuid,text,integer,text,boolean,uuid)'::regprocedure);
  if length(v_definition)-length(replace(v_definition,v_stage_unit_lock,''))<>length(v_stage_unit_lock) then
    raise exception 'Workspace stage admission could not match the unit lock';
  end if;
  execute replace(v_definition,v_stage_unit_lock,
    E'  ) order by u.id for update nowait;\n  perform 1 from public.tenancies');
end;
$migration$;

commit;
