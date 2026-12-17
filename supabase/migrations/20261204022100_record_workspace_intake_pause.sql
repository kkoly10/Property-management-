begin;

create table private.workspace_intake_actions (
  organization_id uuid not null references public.organizations(id) on delete restrict,
  version integer not null check (version>0),
  operation_id uuid not null,
  actor_user_id uuid not null,
  action text not null check (action in ('pause','resume')),
  review_case_id uuid,
  review_case_version integer,
  prior_status public.organization_status not null,
  next_status public.organization_status not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (organization_id,version),
  unique (organization_id,operation_id),
  check ((action='pause' and review_case_id is not null and review_case_version is not null and review_case_version>0
      and prior_status in ('trial','active') and next_status='closing')
    or (action='resume' and review_case_id is null and review_case_version is null
      and prior_status='closing' and next_status in ('trial','active')))
);
alter table private.workspace_intake_actions enable row level security;
revoke all on private.workspace_intake_actions from public,anon,authenticated,service_role;

create function public.get_workspace_intake_control(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_last private.workspace_intake_actions%rowtype;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  select * into v_last from private.workspace_intake_actions a
    where a.organization_id=p_organization_id order by a.version desc limit 1;
  return jsonb_build_object('organizationId',p_organization_id,'version',coalesce(v_last.version,0),
    'action',v_last.action,'recordedAt',v_last.recorded_at,'activeRentSchedules',(
      select count(*) from public.charge_schedules s where s.organization_id=p_organization_id
        and s.status='active' and s.next_run_on is not null
    ));
end;
$$;
revoke all on function public.get_workspace_intake_control(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_intake_control(uuid) to authenticated;

create function public.record_workspace_intake_action(
  p_organization_id uuid,p_expected_version integer,p_review_case_id uuid,p_review_case_version integer,
  p_action text,p_operation_id uuid,p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_last private.workspace_intake_actions%rowtype;
  v_saved private.workspace_intake_actions%rowtype;
  v_case private.organization_closure_actions%rowtype;
  v_status public.organization_status;
  v_next public.organization_status;
  v_admits boolean;
  v_counts jsonb;
  v_receipt jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_operation_id is null or p_confirmed is distinct from true or p_expected_version is null
    or p_expected_version not between 0 and 2147483646 or p_action is null or p_action not in ('pause','resume')
    or (p_action='pause' and (p_review_case_id is null or coalesce(p_review_case_version,0)<1))
    or (p_action='resume' and (p_review_case_id is not null or p_review_case_version is not null)) then
    raise exception using errcode='22023',message='INVALID_WORKSPACE_INTAKE_ACTION';
  end if;

  -- The marker uses shared admissions. A stronger snapshot taken before a
  -- legitimate admission commits cannot prove the current blocker counts.
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception using errcode='40001',message='WORKSPACE_INTAKE_REFRESH_REQUIRED';
  end if;
  perform private.lock_staff_management(p_organization_id);
  perform private.require_workspace_closure_owner(p_organization_id);
  perform pg_advisory_xact_lock(hashtextextended('workspace_closure:'||p_organization_id::text,0));

  select * into v_saved from private.workspace_intake_actions a
    where a.organization_id=p_organization_id and a.operation_id=p_operation_id;
  if found then
    if v_saved.actor_user_id<>v_actor or v_saved.action<>p_action or v_saved.version<>p_expected_version+1
      or v_saved.review_case_id is distinct from p_review_case_id
      or v_saved.review_case_version is distinct from p_review_case_version then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('organizationId',p_organization_id,'version',v_saved.version,'action',v_saved.action,
      'organizationStatus',v_saved.next_status,'recordedAt',v_saved.recorded_at,'replayed',true);
  end if;

  select o.status into strict v_status from public.organizations o
    where o.id=p_organization_id for no key update;
  select a.allows_new_work into strict v_admits from private.workspace_work_admission a
    where a.organization_id=p_organization_id for update;
  select * into v_last from private.workspace_intake_actions a
    where a.organization_id=p_organization_id order by a.version desc limit 1;
  if coalesce(v_last.version,0)<>p_expected_version then
    raise exception using errcode='40001',message='WORKSPACE_INTAKE_VERSION_CONFLICT';
  end if;

  if p_action='pause' then
    if v_status not in ('trial','active') or not v_admits or v_last.action='pause' then
      raise exception using errcode='23514',message='WORKSPACE_INTAKE_ACTION_UNAVAILABLE';
    end if;
    select * into v_case from private.organization_closure_actions a
      where a.organization_id=p_organization_id order by a.id desc limit 1;
    if not found or v_case.case_id<>p_review_case_id or v_case.case_version<>p_review_case_version
      or v_case.status<>'reviewed' then
      raise exception using errcode='40001',message='CLOSURE_VERSION_CONFLICT';
    end if;
    v_counts:=public.get_organization_closure_readiness(p_organization_id)->'counts';
    if exists (select 1 from unnest(array['occupiedTenancies','scheduledTenancies',
        'scheduledRenewals','pendingAgreements','pendingDocumentSignatures']) b(key)
        where coalesce((v_counts->>b.key)::bigint,-1)<>0)
      or exists (select 1 from public.charge_schedules s where s.organization_id=p_organization_id
        and s.status='active' and s.next_run_on is not null) then
      raise exception using errcode='23514',message='WORKSPACE_INTAKE_OCCUPANCY_BLOCKED';
    end if;
    v_next:='closing';
  else
    if v_status<>'closing' or v_admits or v_last.action is distinct from 'pause' then
      raise exception using errcode='23514',message='WORKSPACE_INTAKE_ACTION_UNAVAILABLE';
    end if;
    v_next:=v_last.prior_status;
  end if;

  update public.organizations o set status=v_next,updated_at=clock_timestamp() where o.id=p_organization_id;
  insert into private.workspace_intake_actions(organization_id,version,operation_id,actor_user_id,
    action,review_case_id,review_case_version,prior_status,next_status)
  values(p_organization_id,p_expected_version+1,p_operation_id,v_actor,p_action,
    p_review_case_id,p_review_case_version,v_status,v_next) returning * into v_saved;
  v_receipt:=jsonb_build_object('organizationId',p_organization_id,'version',v_saved.version,'action',p_action,
    'organizationStatus',v_next,'recordedAt',v_saved.recorded_at);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,
    resource_type,resource_id,correlation_id,before_data,after_data)
  values(p_organization_id,v_actor,'user','workspace_intake.'||p_action,'organization',p_organization_id,p_operation_id,
    jsonb_build_object('organizationStatus',v_status),v_receipt);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,'workspace_intake.'||p_action,'organization',p_organization_id,p_operation_id,v_receipt);
  return v_receipt||jsonb_build_object('replayed',false);
end;
$$;
revoke all on function public.record_workspace_intake_action(uuid,integer,uuid,integer,text,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.record_workspace_intake_action(uuid,integer,uuid,integer,text,uuid,boolean) to authenticated;

-- Ordinary delivery of retained evidence and previously requested signatures
-- use the existing authority. Only a new signature request admits new work.
create trigger fence_workspace_new_document_signature_insert before insert on public.document_deliveries
  for each row when (new.signature_requested_at is not null) execute function private.fence_workspace_new_work();
create trigger fence_workspace_new_document_signature_update before update of signature_requested_at on public.document_deliveries
  for each row when (new.signature_requested_at is not null
    and old.signature_requested_at is distinct from new.signature_requested_at)
  execute function private.fence_workspace_new_work();

commit;
