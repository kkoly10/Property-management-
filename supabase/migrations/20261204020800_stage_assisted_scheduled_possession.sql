begin;

-- The active flag is on the row the tenancy worker updates. A stale worker
-- snapshot cannot start a row that changed after its scan.
alter table public.tenancies add column assisted_possession_stage text
  check (assisted_possession_stage in ('held','released'));
alter table public.tenancies add constraint tenancies_assisted_hold_excludes_live_possession
  check (assisted_possession_stage is distinct from 'held' or status not in ('active','notice_given','move_out_in_progress'));

create table private.assisted_possession_actions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  assessment_id uuid not null,
  import_job_id uuid not null references public.import_jobs(id) on delete restrict,
  property_id uuid not null,
  review_id uuid not null references private.assisted_cutover_reviews(id) on delete restrict,
  proof_hash text not null check (proof_hash~'^[0-9a-f]{64}$'),
  version integer not null check (version>0),
  state text not null check (state in ('held','released')),
  tenancy_ids uuid[] not null check (cardinality(tenancy_ids) between 1 and 100),
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  operation_key uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (organization_id,import_job_id,property_id,version),
  unique (organization_id,actor_user_id,operation_key),
  foreign key (organization_id,property_id) references public.properties(organization_id,id) on delete restrict,
  foreign key (assessment_id,organization_id) references private.assisted_workspace_claims(assessment_id,organization_id) on delete restrict
);
alter table private.assisted_possession_actions enable row level security;
revoke all on private.assisted_possession_actions from public,anon,authenticated,service_role;

create function private.guard_assisted_scheduled_possession()
returns trigger language plpgsql set search_path='' as $$
begin
  raise exception using errcode='23514',message='ASSISTED_POSSESSION_HELD';
end;
$$;
revoke all on function private.guard_assisted_scheduled_possession() from public,anon,authenticated,service_role;
create trigger guard_assisted_scheduled_possession before update of status on public.tenancies
  for each row when (old.assisted_possession_stage='held' and new.status in ('active','notice_given','move_out_in_progress'))
  execute function private.guard_assisted_scheduled_possession();

-- Both worker candidate selection and its post-unit-lock recheck call this
-- predicate. Keep ordinary scheduled source rules identical.
create or replace function private.scheduled_tenancy_source_available(p_organization_id uuid,p_tenancy_id uuid,p_pinned_version_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from public.tenancies t
    join public.documents d on d.tenancy_id=t.id and d.organization_id=t.organization_id
    join public.document_versions dv on dv.document_id=d.id and dv.organization_id=d.organization_id
    where t.id=p_tenancy_id and t.organization_id=p_organization_id
      and t.assisted_possession_stage is distinct from 'held'
      and (t.assisted_possession_stage is null or p_pinned_version_id is not null)
      and d.status='active' and d.document_type in ('lease','signed_lease')
      and dv.upload_status='clean' and dv.storage_bucket='private-documents'
      and (p_pinned_version_id is null or dv.id=p_pinned_version_id)
  );
$$;

-- A held import remains visible under the active assessment even if there are
-- additional ready jobs. Existing reservation cancellation remains available.
create function private.guard_assisted_validation_with_possession_hold()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists (
    select 1 from private.assisted_validation_receipts r
    join private.import_rows ir on ir.import_job_id=r.import_job_id and ir.committed_resource_type='tenancy'
    join public.tenancies t on t.organization_id=r.organization_id and t.id=ir.committed_resource_id
    where r.assessment_id=old.assessment_id and r.revision=old.revision
      and t.status='scheduled' and t.assisted_possession_stage='held'
  ) then
    raise exception using errcode='23514',message='ASSISTED_VALIDATION_HAS_HELD_POSSESSION';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_assisted_validation_with_possession_hold() from public,anon,authenticated,service_role;
create trigger guard_assisted_validation_with_possession_hold before update of revision on private.assisted_workspace_claims
  for each row when (old.revision is distinct from new.revision)
  execute function private.guard_assisted_validation_with_possession_hold();

create function private.assisted_possession_cohort(p_organization_id uuid,p_import_job_id uuid)
returns table (tenancy_id uuid,property_id uuid,property_name text,unit_id uuid,lease_id uuid,scheduled boolean,pinned_clean boolean)
language sql stable set search_path='' as $$
  select t.id,t.property_id,p.name,t.unit_id,t.lease_id,t.status='scheduled',
    exists (
      select 1 from public.document_versions v
      join public.documents d on d.organization_id=v.organization_id and d.id=v.document_id
      where v.organization_id=t.organization_id and v.id=l.signed_document_version_id
        and v.upload_status='clean' and v.storage_bucket='private-documents' and v.mime_type='application/pdf'
        and d.property_id=t.property_id and d.unit_id=t.unit_id and d.tenancy_id=t.id
        and d.status='active' and d.document_type in ('lease','signed_lease')
    )
  from public.import_jobs j join private.import_rows r on r.import_job_id=j.id
    join public.tenancies t on t.organization_id=j.organization_id and t.id=r.committed_resource_id
    join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id and l.source='imported'
    join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
  where j.id=p_import_job_id and j.organization_id=p_organization_id and j.import_type='combined' and j.status='completed'
    and r.proposed_action='create_combined' and r.committed_resource_type='tenancy'
$$;
revoke all on function private.assisted_possession_cohort(uuid,uuid) from public,anon,authenticated,service_role;

create function public.get_assisted_possession_stages(p_organization_id uuid,p_import_job_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if not exists (
    select 1 from private.assisted_workspace_claims c join private.assisted_validation_receipts r
      on r.assessment_id=c.assessment_id and r.organization_id=c.organization_id and r.revision=c.revision
    where c.organization_id=p_organization_id and r.import_job_id=p_import_job_id
  ) then return '[]'::jsonb; end if;
  return coalesce((
    with properties as (
      select c.property_id,c.property_name,count(*) as total,count(*) filter(where c.scheduled) as scheduled,
        count(*) filter(where c.pinned_clean) as pinned
      from private.assisted_possession_cohort(p_organization_id,p_import_job_id) c
      group by c.property_id,c.property_name
    )
    select jsonb_agg(jsonb_build_object('propertyId',p.property_id,'propertyName',p.property_name,
      'tenancies',p.total,'scheduled',p.scheduled,'cleanAgreements',p.pinned,'version',coalesce(a.version,0),
      'state',a.state,'recordedAt',a.recorded_at) order by lower(p.property_name),p.property_id)
    from properties p left join lateral (
      select x.version,x.state,x.recorded_at from private.assisted_possession_actions x
      where x.organization_id=p_organization_id and x.import_job_id=p_import_job_id and x.property_id=p.property_id
      order by x.version desc limit 1
    ) a on true
  ),'[]'::jsonb);
end;
$$;
revoke all on function public.get_assisted_possession_stages(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_assisted_possession_stages(uuid,uuid) to authenticated;

create function public.record_assisted_possession_stage(
  p_organization_id uuid,p_import_job_id uuid,p_property_id uuid,p_review_id uuid,p_proof_hash text,
  p_expected_version integer,p_state text,p_confirmed boolean,p_operation_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_assessment_id uuid;
  v_revision integer;
  v_proof jsonb;
  v_review private.assisted_cutover_reviews%rowtype;
  v_last private.assisted_possession_actions%rowtype;
  v_action private.assisted_possession_actions%rowtype;
  v_tenancy_ids uuid[];
  v_total integer;
  v_scheduled integer;
  v_clean integer;
  v_response jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_confirmed is distinct from true or p_import_job_id is null or p_property_id is null or p_review_id is null
    or coalesce(p_proof_hash,'')!~'^[0-9a-f]{64}$' or p_expected_version is null or p_expected_version<0
    or p_state is null or p_state not in ('held','released') or p_operation_key is null then
    raise exception using errcode='22023',message='ASSISTED_POSSESSION_CONFIRMATION_REQUIRED';
  end if;
  select c.assessment_id into v_assessment_id from private.assisted_workspace_claims c where c.organization_id=p_organization_id;
  if not found then raise exception using errcode='42501',message='ASSISTED_ASSESSMENT_UNAVAILABLE'; end if;
  perform 1 from private.enterprise_assessments a where a.id=v_assessment_id for share;
  select c.revision into strict v_revision from private.assisted_workspace_claims c
    where c.organization_id=p_organization_id and c.assessment_id=v_assessment_id for update;
  select a.* into v_action from private.assisted_possession_actions a where a.organization_id=p_organization_id
    and a.actor_user_id=auth.uid() and a.operation_key=p_operation_key;
  if found then
    if (v_action.import_job_id,v_action.property_id,v_action.review_id,v_action.proof_hash,v_action.version-1,v_action.state)
      is distinct from (p_import_job_id,p_property_id,p_review_id,p_proof_hash,p_expected_version,p_state) then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('stageActionId',v_action.id,'state',v_action.state,'version',v_action.version,'recordedAt',v_action.recorded_at);
  end if;

  if not private.lock_workspace_open_for_new_work(p_organization_id) or not exists (
    select 1 from private.enterprise_assessments a join public.organizations o on o.id=p_organization_id
    where a.id=v_assessment_id and a.status='validation_handoff' and a.expires_at>now() and o.status in ('trial','active')
  ) then raise exception using errcode='55000',message='ASSISTED_POSSESSION_UNAVAILABLE'; end if;
  select a.* into v_last from private.assisted_possession_actions a where a.organization_id=p_organization_id
    and a.import_job_id=p_import_job_id and a.property_id=p_property_id order by a.version desc limit 1;
  if coalesce(v_last.version,0)<>p_expected_version or (p_state='held' and v_last.state='held')
    or (p_state='released' and v_last.state is distinct from 'held') then
    raise exception using errcode='23505',message='ASSISTED_POSSESSION_VERSION_CONFLICT';
  end if;
  select x.* into v_review from private.assisted_cutover_reviews x
    where x.organization_id=p_organization_id and x.assessment_id=v_assessment_id
    order by x.recorded_at desc,x.id desc limit 1;
  if v_review.id is distinct from p_review_id or v_review.proof_hash is distinct from p_proof_hash then
    raise exception using errcode='55000',message='ASSISTED_POSSESSION_REVIEW_CHANGED';
  end if;
  perform 1 from public.import_jobs j join private.assisted_validation_receipts r on r.import_job_id=j.id
    and r.organization_id=j.organization_id
  where j.id=p_import_job_id and j.organization_id=p_organization_id and r.id=v_review.validation_receipt_id
    and r.assessment_id=v_assessment_id and r.revision=v_revision and j.status='completed' for share of j;
  if not found then raise exception using errcode='55000',message='ASSISTED_POSSESSION_REVIEW_CHANGED'; end if;

  select count(*),array_agg(c.tenancy_id order by c.tenancy_id) into v_total,v_tenancy_ids
    from private.assisted_possession_cohort(p_organization_id,p_import_job_id) c where c.property_id=p_property_id;
  if v_total not between 1 and 100 or not private.has_property_access(p_property_id,'lease.manage') then
    raise exception using errcode='55000',message='ASSISTED_POSSESSION_PROPERTY_UNAVAILABLE';
  end if;
  if v_last.id is not null and v_tenancy_ids is distinct from v_last.tenancy_ids then
    raise exception using errcode='55000',message='ASSISTED_POSSESSION_REVIEW_CHANGED';
  end if;

  -- Match the worker and lease mutations' unit-first order. An already started
  -- member disqualifies the whole property, including an otherwise valid hold.
  perform 1 from public.units u where u.organization_id=p_organization_id and u.id in (
    select t.unit_id from public.tenancies t where t.id=any(v_tenancy_ids)
  ) order by u.id for update;
  perform 1 from public.tenancies t where t.organization_id=p_organization_id and t.id=any(v_tenancy_ids)
    order by t.id for no key update;
  perform 1 from public.leases l where l.organization_id=p_organization_id and l.id in (
    select t.lease_id from public.tenancies t where t.id=any(v_tenancy_ids)
  ) order by l.id for share;
  perform 1 from public.documents d where d.organization_id=p_organization_id and d.id in (
    select v.document_id from public.document_versions v join public.leases l on l.signed_document_version_id=v.id
      join public.tenancies t on t.lease_id=l.id where t.id=any(v_tenancy_ids)
    union
    select j.source_document_id from public.import_jobs j where j.id=p_import_job_id
  ) order by d.id for share;
  perform 1 from public.document_versions v where v.organization_id=p_organization_id and v.id in (
    select l.signed_document_version_id from public.leases l join public.tenancies t on t.lease_id=l.id where t.id=any(v_tenancy_ids)
    union
    select j.source_document_version_id from public.import_jobs j where j.id=p_import_job_id
  ) order by v.id for share;

  select count(*) filter(where c.scheduled),count(*) filter(where c.pinned_clean) into v_scheduled,v_clean
    from private.assisted_possession_cohort(p_organization_id,p_import_job_id) c
    where c.property_id=p_property_id and c.tenancy_id=any(v_tenancy_ids);
  if v_scheduled<>v_total then
    raise exception using errcode='55000',message='ASSISTED_POSSESSION_NOT_ALL_SCHEDULED';
  end if;
  if p_state='released' and v_clean<>v_total then
    raise exception using errcode='55000',message='ASSISTED_POSSESSION_CLEAN_AGREEMENTS_REQUIRED';
  end if;
  v_proof:=private.assisted_cutover_proof(p_organization_id,v_assessment_id);
  if v_proof->>'proofHash' is distinct from p_proof_hash
    or v_proof->>'validationReceiptId' is distinct from v_review.validation_receipt_id::text then
    raise exception using errcode='55000',message='ASSISTED_POSSESSION_REVIEW_CHANGED';
  end if;

  update public.tenancies t set assisted_possession_stage=p_state where t.organization_id=p_organization_id and t.id=any(v_tenancy_ids);
  insert into private.assisted_possession_actions(organization_id,assessment_id,import_job_id,property_id,review_id,
    proof_hash,version,state,tenancy_ids,actor_user_id,operation_key)
  values(p_organization_id,v_assessment_id,p_import_job_id,p_property_id,p_review_id,p_proof_hash,
    p_expected_version+1,p_state,v_tenancy_ids,auth.uid(),p_operation_key) returning * into v_action;
  v_response:=jsonb_build_object('stageActionId',v_action.id,'state',v_action.state,'version',v_action.version,'recordedAt',v_action.recorded_at);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values(p_organization_id,auth.uid(),'user','assisted_implementation.possession_'||p_state,'property',p_property_id,p_operation_key,
    v_response||jsonb_build_object('importJobId',p_import_job_id,'reviewId',p_review_id,'tenancies',v_total));
  return v_response;
end;
$$;
revoke all on function public.record_assisted_possession_stage(uuid,uuid,uuid,uuid,text,integer,text,boolean,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.record_assisted_possession_stage(uuid,uuid,uuid,uuid,text,integer,text,boolean,uuid) to authenticated;

create or replace function public.start_due_homeowner_tenancies(p_at timestamptz,p_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_candidate record; v_started integer:=0; v_examined integer:=0; v_correlation uuid; v_stage text;
begin
  if p_at is null or p_limit is null or p_limit not between 1 and 500 then
    raise exception using errcode='22023',message='INVALID_START_BATCH';
  end if;
  for v_candidate in
    select t.id,t.organization_id,t.unit_id,t.possession_start,p.time_zone
    from public.tenancies t
    join public.leases l on l.id=t.lease_id and l.organization_id=t.organization_id
    join public.properties p on p.id=t.property_id and p.organization_id=t.organization_id
    join public.units u on u.id=t.unit_id and u.organization_id=t.organization_id
    join public.accounting_books b on b.id=p.accounting_book_id and b.organization_id=t.organization_id
    join pg_timezone_names tz on tz.name=p.time_zone
    join private.workspace_work_admission a on a.organization_id=t.organization_id and a.allows_new_work
    where t.status='scheduled' and l.status='active'
      and not exists (
        select 1 from private.tenancy_move_in m where m.tenancy_id=t.id and m.state in ('planned','no_show')
      )
      and t.possession_start<=(p_at at time zone tz.name)::date
      and (t.possession_end is null or t.possession_end>=(p_at at time zone tz.name)::date)
      and u.operational_status='active' and u.archived_at is null and p.archived_at is null
      and p.status<>'archived' and b.status='open'
      and private.scheduled_tenancy_source_available(t.organization_id,t.id,l.signed_document_version_id)
      and not exists (
        select 1 from public.tenancies current_possession
        where current_possession.unit_id=t.unit_id
          and current_possession.status in ('active','notice_given','move_out_in_progress')
      )
      and not private.unit_handback_blocks_start(t.organization_id,t.unit_id,(p_at at time zone tz.name)::date)
    order by t.possession_start,t.unit_id,t.id limit p_limit
  loop
    v_examined:=v_examined+1;
    -- Take the shared closure marker before the unit, like a staged hold.
    if not private.lock_workspace_open_for_new_work(v_candidate.organization_id) then continue; end if;
    perform 1 from public.units u where u.id=v_candidate.unit_id
      and u.organization_id=v_candidate.organization_id and u.operational_status='active' and u.archived_at is null
      for update skip locked;
    if not found then continue; end if;
    select t.assisted_possession_stage into v_stage from public.tenancies t where t.id=v_candidate.id and t.status='scheduled';
    if not found or v_stage='held' then continue; end if;
    if v_stage='released' then
      -- A concurrent source change wins this pass. If we acquire the locks,
      -- the exact signed evidence remains eligible through the start commit.
      perform 1 from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
        join public.document_versions dv on dv.organization_id=l.organization_id and dv.id=l.signed_document_version_id
        join public.documents d on d.organization_id=dv.organization_id and d.id=dv.document_id
      where t.id=v_candidate.id and l.status='active' and dv.upload_status='clean' and dv.storage_bucket='private-documents'
        and dv.mime_type='application/pdf' and d.property_id=t.property_id and d.unit_id=t.unit_id and d.tenancy_id=t.id
        and d.status='active' and d.document_type in ('lease','signed_lease') for share of d,dv skip locked;
      if not found then continue; end if;
    end if;
    v_correlation:=gen_random_uuid();
    update public.tenancies t set status='active',updated_at=now()
      where t.id=v_candidate.id and t.status='scheduled'
        and not exists (
          select 1 from private.tenancy_move_in m where m.tenancy_id=t.id and m.state in ('planned','no_show')
        )
        and t.possession_start<=(p_at at time zone v_candidate.time_zone)::date
        and (t.possession_end is null or t.possession_end>=(p_at at time zone v_candidate.time_zone)::date)
        and not exists (
          select 1 from public.tenancies current_possession where current_possession.unit_id=t.unit_id
            and current_possession.status in ('active','notice_given','move_out_in_progress')
        )
        and not private.unit_handback_blocks_start(t.organization_id,t.unit_id,(p_at at time zone v_candidate.time_zone)::date)
        and exists (
          select 1 from public.leases l where l.id=t.lease_id and l.organization_id=t.organization_id and l.status='active'
            and private.scheduled_tenancy_source_available(t.organization_id,t.id,l.signed_document_version_id)
        );
    if not found then continue; end if;
    v_started:=v_started+1;
    insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
      values(v_candidate.organization_id,'system','tenancy.started','tenancy',v_candidate.id,v_correlation,
        jsonb_build_object('possessionStart',v_candidate.possession_start,'evaluatedAt',p_at,'timeZone',v_candidate.time_zone));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
      values(v_candidate.organization_id,'tenancy.started','tenancy',v_candidate.id,v_correlation,
        jsonb_build_object('tenancyId',v_candidate.id,'possessionStart',v_candidate.possession_start));
  end loop;
  return jsonb_build_object('started',v_started,'limitReached',v_examined=p_limit,'evaluatedAt',p_at);
end;
$$;

commit;
