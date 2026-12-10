begin;

create function private.workspace_archive_review_context(p_organization_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('intakeVersion',i.version,'caseId',c.case_id,'caseVersion',c.case_version)
  from public.organizations o
  join private.workspace_work_admission admission on admission.organization_id=o.id
  cross join lateral (
    select a.version,a.action,a.review_case_id,a.review_case_version from private.workspace_intake_actions a
    where a.organization_id=o.id order by a.version desc limit 1
  ) i
  cross join lateral (
    select a.case_id,a.case_version,a.status from private.organization_closure_actions a
    where a.organization_id=o.id order by a.id desc limit 1
  ) c
  where o.id=p_organization_id and o.status='closing' and not admission.allows_new_work and not admission.is_closed
    and i.action='pause' and c.status='reviewed' and i.review_case_id=c.case_id and i.review_case_version<=c.case_version
$$;
revoke all on function private.workspace_archive_review_context(uuid) from public,anon,authenticated,service_role;

-- Capture the visible pause and review in the SELECT that builds records.json.
-- A subsequent audit INSERT or elapsed timestamp cannot prove snapshot visibility.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.prepare_portfolio_export(uuid,boolean)'::regprocedure);
  v_declaration text:=$match$  v_snapshot_digest text;$match$;
  v_select_end text:=$match$from pinned_files),'[]'::jsonb)
  into v_snapshot_text,v_records_count,v_document_bytes,v_pinned_files;$match$;
  v_audit text:=$match$        from jsonb_array_elements(v_pinned_files) with ordinality f),'[]'::jsonb)
    ));$match$;
begin
  if length(v_definition)-length(replace(v_definition,v_declaration,''))<>length(v_declaration)
     or length(v_definition)-length(replace(v_definition,v_select_end,''))<>length(v_select_end)
     or length(v_definition)-length(replace(v_definition,v_audit,''))<>length(v_audit) then
    raise exception 'Workspace archive review could not match the portfolio snapshot body';
  end if;
  v_definition:=replace(v_definition,v_declaration,v_declaration||E'\n  v_archive_review_context jsonb;');
  v_definition:=replace(v_definition,v_select_end,$replace$from pinned_files),'[]'::jsonb),
    private.workspace_archive_review_context(p_organization_id)
  into v_snapshot_text,v_records_count,v_document_bytes,v_pinned_files,v_archive_review_context;$replace$);
  execute replace(v_definition,v_audit,$replace$        from jsonb_array_elements(v_pinned_files) with ordinality f),'[]'::jsonb)
    )||case when v_archive_review_context is not null then jsonb_build_object('archiveReviewContext',v_archive_review_context)
        else '{}'::jsonb end);$replace$);
end;
$migration$;

create table private.workspace_archive_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  case_id uuid not null,
  case_version integer not null,
  intake_version integer not null,
  generation_audit_id uuid not null references audit.audit_events(id) on delete restrict,
  snapshot_audit_id uuid not null references audit.audit_events(id) on delete restrict,
  export_id uuid not null,
  manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  operation_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (organization_id,actor_user_id,operation_id),
  unique (organization_id,generation_audit_id),
  foreign key (organization_id,case_id,case_version)
    references private.organization_closure_actions(organization_id,case_id,case_version) on delete restrict,
  foreign key (organization_id,intake_version)
    references private.workspace_intake_actions(organization_id,version) on delete restrict
);
alter table private.workspace_archive_reviews enable row level security;
revoke all on private.workspace_archive_reviews from public,anon,authenticated,service_role;
create index workspace_archive_reviews_actor_recent_idx
  on private.workspace_archive_reviews(organization_id,actor_user_id,recorded_at desc,id desc);
create index portfolio_export_archive_generation_actor_recent_idx
  on audit.audit_events(organization_id,actor_user_id,occurred_at desc,id desc)
  where action_code='portfolio_export.archive_generated';

create function private.workspace_archive_review_receipt(p_review private.workspace_archive_reviews)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('reviewId',p_review.id,'exportId',p_review.export_id,'generationAuditId',p_review.generation_audit_id,
    'manifestSha256',p_review.manifest_sha256,'intakeVersion',p_review.intake_version,'caseId',p_review.case_id,
    'caseVersion',p_review.case_version,'recordedAt',p_review.recorded_at)
$$;
revoke all on function private.workspace_archive_review_receipt(private.workspace_archive_reviews)
  from public,anon,authenticated,service_role;

create function private.workspace_archive_review_candidates(p_organization_id uuid,p_actor uuid,p_context jsonb)
returns table(generation_audit_id uuid,snapshot_audit_id uuid,export_id uuid,manifest_sha256 text,record_count integer,
  original_count integer,originals_requested boolean,generated_at timestamptz)
language sql stable set search_path='' as $$
  select g.id,p.id,g.resource_id,g.after_data->>'manifestSha256',(g.after_data->>'recordCount')::integer,
    (g.after_data->>'originalCount')::integer,(p.after_data->>'originalsRequested')::boolean,g.occurred_at
  from audit.audit_events g
  join audit.audit_events p on p.id=(g.after_data->>'snapshotAuditId')::uuid and p.organization_id=g.organization_id
    and p.actor_user_id=g.actor_user_id and p.resource_id=g.resource_id and p.correlation_id=g.correlation_id
    and p.action_code='portfolio_export.snapshot_prepared' and p.resource_type='portfolio_export'
    and p.after_data->>'snapshotSha256'=g.after_data->>'snapshotSha256'
  where g.organization_id=p_organization_id and g.actor_user_id=p_actor and g.action_code='portfolio_export.archive_generated'
    and g.resource_type='portfolio_export' and g.resource_id=g.correlation_id
    and p.after_data->'archiveReviewContext'=p_context
$$;
revoke all on function private.workspace_archive_review_candidates(uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create function public.get_workspace_archive_review(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_actor uuid:=auth.uid();
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  return (
    with context as materialized (select private.workspace_archive_review_context(p_organization_id) as value)
    select jsonb_build_object('organizationId',p_organization_id,'context',context.value,
      'candidates',coalesce((select jsonb_agg(candidate.data order by candidate.generated_at desc,candidate.generation_audit_id desc)
        from (select c.generated_at,c.generation_audit_id,jsonb_build_object('generationAuditId',c.generation_audit_id,
          'exportId',c.export_id,'recordCount',c.record_count,'originalCount',c.original_count,
          'originalsRequested',c.originals_requested,'generatedAt',c.generated_at) as data
          from private.workspace_archive_review_candidates(p_organization_id,v_actor,context.value) c
          where not exists(select 1 from private.workspace_archive_reviews w
            where w.organization_id=p_organization_id and w.generation_audit_id=c.generation_audit_id)
          order by c.generated_at desc,c.generation_audit_id desc limit 12) candidate),'[]'::jsonb),
      'reviews',coalesce((select jsonb_agg(receipt.data order by receipt.recorded_at desc,receipt.id desc)
        from (select r.recorded_at,r.id,private.workspace_archive_review_receipt(r) as data
          from private.workspace_archive_reviews r where r.organization_id=p_organization_id and r.actor_user_id=v_actor
          order by r.recorded_at desc,r.id desc limit 12) receipt),'[]'::jsonb))
    from context
  );
end;
$$;
revoke all on function public.get_workspace_archive_review(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_archive_review(uuid) to authenticated;

create function public.record_workspace_archive_review(
  p_organization_id uuid,p_case_id uuid,p_case_version integer,p_intake_version integer,p_generation_audit_id uuid,
  p_manifest_sha256 text,p_operation_id uuid,p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_checked_at timestamptz;
  v_context jsonb;
  v_archive record;
  v_saved private.workspace_archive_reviews%rowtype;
  v_receipt jsonb;
  v_digest text:=lower(trim(coalesce(p_manifest_sha256,'')));
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_case_id is null or coalesce(p_case_version,0)<1 or coalesce(p_intake_version,0)<1 or p_generation_audit_id is null
    or v_digest !~ '^[0-9a-f]{64}$' or p_operation_id is null or p_confirmed is distinct from true then
    raise exception using errcode='22023',message='INVALID_WORKSPACE_ARCHIVE_REVIEW';
  end if;
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception using errcode='40001',message='WORKSPACE_ARCHIVE_REVIEW_REFRESH_REQUIRED';
  end if;

  perform private.lock_authority_write('staff',p_organization_id);
  perform pg_advisory_xact_lock(hashtextextended('workspace_closure:'||p_organization_id::text,0));
  perform 1 from public.organizations o where o.id=p_organization_id for no key update;
  v_checked_at:=clock_timestamp();
  if not exists (
    select 1 from public.organization_memberships m
    join public.role_definitions r on r.code=m.role_code and r.organization_wide_allowed
    where m.organization_id=p_organization_id and m.user_id=v_actor and m.role_code='org_owner'
      and m.status='active' and m.starts_at<=v_checked_at and (m.ends_at is null or m.ends_at>v_checked_at)
      and not exists (select 1 from public.membership_property_scopes s where s.membership_id=m.id)
  ) then raise exception using errcode='42501',message='WORKSPACE_OWNER_REQUIRED'; end if;

  select r.* into v_saved from private.workspace_archive_reviews r
    where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.operation_id=p_operation_id;
  if found then
    if (v_saved.case_id,v_saved.case_version,v_saved.intake_version,v_saved.generation_audit_id,v_saved.manifest_sha256)
      is distinct from (p_case_id,p_case_version,p_intake_version,p_generation_audit_id,v_digest) then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return private.workspace_archive_review_receipt(v_saved);
  end if;

  v_context:=private.workspace_archive_review_context(p_organization_id);
  if v_context is distinct from jsonb_build_object('caseId',p_case_id,'caseVersion',p_case_version,'intakeVersion',p_intake_version) then
    raise exception using errcode='40001',message='WORKSPACE_ARCHIVE_REVIEW_VERSION_CONFLICT';
  end if;
  select c.* into v_archive from private.workspace_archive_review_candidates(p_organization_id,v_actor,v_context) c
    where c.generation_audit_id=p_generation_audit_id;
  if not found then raise exception using errcode='P0002',message='WORKSPACE_ARCHIVE_UNAVAILABLE'; end if;
  if v_archive.manifest_sha256 is distinct from v_digest then
    raise exception using errcode='22023',message='WORKSPACE_ARCHIVE_CHECKSUM_MISMATCH';
  end if;
  if exists(select 1 from private.workspace_archive_reviews r where r.organization_id=p_organization_id
    and r.generation_audit_id=p_generation_audit_id) then
    raise exception using errcode='23505',message='WORKSPACE_ARCHIVE_ALREADY_REVIEWED';
  end if;

  insert into private.workspace_archive_reviews(organization_id,actor_user_id,case_id,case_version,intake_version,
    generation_audit_id,snapshot_audit_id,export_id,manifest_sha256,operation_id)
  values(p_organization_id,v_actor,p_case_id,p_case_version,p_intake_version,v_archive.generation_audit_id,
    v_archive.snapshot_audit_id,v_archive.export_id,v_digest,p_operation_id) returning * into v_saved;
  v_receipt:=private.workspace_archive_review_receipt(v_saved);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values(p_organization_id,v_actor,'user','workspace_archive.review_recorded','workspace_archive_review',v_saved.id,p_operation_id,v_receipt);
  return v_receipt;
end;
$$;
revoke all on function public.record_workspace_archive_review(uuid,uuid,integer,integer,uuid,text,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.record_workspace_archive_review(uuid,uuid,integer,integer,uuid,text,uuid,boolean)
  to authenticated;

commit;
