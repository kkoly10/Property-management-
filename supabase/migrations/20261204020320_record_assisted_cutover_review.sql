begin;

create table private.assisted_cutover_reviews (
  id uuid primary key default gen_random_uuid(),
  assessment_id uuid not null,
  organization_id uuid not null,
  validation_receipt_id uuid not null references private.assisted_validation_receipts(id) on delete restrict,
  proof_hash text not null check (proof_hash ~ '^[0-9a-f]{64}$'),
  proof_summary jsonb not null,
  recorded_by uuid not null references auth.users(id) on delete restrict,
  operation_key uuid not null,
  recorded_at timestamptz not null default statement_timestamp(),
  unique (organization_id,recorded_by,operation_key),
  foreign key (assessment_id,organization_id)
    references private.assisted_workspace_claims(assessment_id,organization_id) on delete restrict
);
create index assisted_cutover_review_history_idx
  on private.assisted_cutover_reviews(assessment_id,recorded_at desc,id desc);
alter table private.assisted_cutover_reviews enable row level security;
revoke all on private.assisted_cutover_reviews from public,anon,authenticated,service_role;

-- Verification is intentionally for combined import only. Its import rows point to
-- the exact created tenancies and the canonical commit audit identifies that batch.
create function private.assisted_cutover_proof(p_organization_id uuid,p_assessment_id uuid)
returns jsonb language sql stable set search_path=''
as $$
  with source as materialized (
    select r.id as validation_receipt_id,j.id as job_id,j.validation_hash,j.committed_at,
      j.source_document_version_id,lower(dv.sha256_hex) as source_sha256,
      audit.id as audit_id,audit.correlation_id,audit.after_data->'committed' as committed,
      report.id as report_id
    from private.assisted_workspace_claims c
    join private.assisted_validation_receipts r on r.assessment_id=c.assessment_id
      and r.organization_id=c.organization_id and r.revision=c.revision
    join public.import_jobs j on j.organization_id=c.organization_id and j.id=r.import_job_id
      and j.import_type='combined' and j.status='completed' and j.committed_at is not null
      and j.validation_hash=r.validation_hash
    join public.document_versions dv on dv.organization_id=j.organization_id
      and dv.id=j.source_document_version_id and dv.document_id=j.source_document_id
      and dv.upload_status='clean' and dv.storage_bucket='private-documents'
    join audit.audit_events audit on audit.organization_id=j.organization_id
      and audit.resource_id=j.id and audit.resource_type='import_job' and audit.action_code='import.committed'
      and audit.after_data->>'validationHash'=r.validation_hash
      and audit.after_data->'committed'=j.summary #> '{commitResponse,committed}'
      and audit.after_data->>'reportDocumentId'=j.summary #>> '{commitResponse,reportDocumentId}'
    join public.documents report on report.organization_id=j.organization_id
      and report.id::text=audit.after_data->>'reportDocumentId' and report.document_type='import_report'
    where c.organization_id=p_organization_id and c.assessment_id=p_assessment_id
  ), outcomes as materialized (
    select r.row_number,r.committed_resource_id as tenancy_id,
      r.normalized_data->>'openingBalanceMinor' as expected_opening_minor,
      t.property_id,t.unit_id,t.household_id,t.receivable_account_id,t.lease_id,t.status as tenancy_status,
      t.possession_start,t.possession_end,l.start_date as lease_start,l.end_date as lease_end,
      l.rent_amount_minor,l.currency_code,l.signed_document_version_id,
      lower(dv.sha256_hex) as agreement_sha256,
      t.id is not null and l.id is not null and u.id is not null and p.id is not null
        and p.status='active' and p.archived_at is null
        and u.operational_status<>'retired' and u.archived_at is null
        and t.status in ('scheduled','active','notice_given','move_out_in_progress')
        and l.status='active' and exists (
          select 1 from audit.audit_events e where e.organization_id=p_organization_id
            and e.correlation_id=s.correlation_id and e.resource_id=l.id and e.action_code='lease.recorded'
            and e.after_data->>'importJobId'=s.job_id::text
        ) as linked
    from source s
    join private.import_rows r on r.import_job_id=s.job_id and r.proposed_action='create_combined'
    left join public.tenancies t on t.organization_id=p_organization_id and t.id=r.committed_resource_id
      and r.committed_resource_type='tenancy'
    left join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id and l.source='imported'
      and l.property_id=t.property_id and l.unit_id=t.unit_id and l.household_id=t.household_id
    left join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id and u.property_id=t.property_id
    left join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    left join public.document_versions dv on dv.organization_id=l.organization_id and dv.id=l.signed_document_version_id
      and dv.upload_status='clean' and dv.storage_bucket='private-documents'
      and exists (select 1 from public.documents d where d.organization_id=dv.organization_id and d.id=dv.document_id
        and d.property_id=t.property_id and d.unit_id=t.unit_id and d.tenancy_id=t.id
        and d.document_type in ('lease','signed_lease') and d.status='active')
  ), opening_ledger as materialized (
    select jt.id,jt.source_id,
      count(*) filter (where j.id is not null) as entry_count,
      coalesce(sum(j.debit_minor::numeric-j.credit_minor::numeric),0) as net,
      coalesce(sum(j.debit_minor::numeric-j.credit_minor::numeric) filter (where a.account_code='1100'),0) as receivable,
      exists (select 1 from public.journal_transactions rev where rev.organization_id=jt.organization_id
        and rev.reversal_of_transaction_id=jt.id) as reversed
    from source s join public.journal_transactions jt on jt.organization_id=p_organization_id
      and jt.correlation_id=s.correlation_id and jt.transaction_type='opening_balance'
      and jt.source_type='tenancy' and jt.metadata->>'importJobId'=s.job_id::text
    left join public.journal_entries j on j.journal_transaction_id=jt.id and j.organization_id=jt.organization_id
      and j.accounting_book_id=jt.accounting_book_id
    left join public.ledger_accounts a on a.id=j.ledger_account_id and a.organization_id=j.organization_id
      and a.accounting_book_id=j.accounting_book_id
    group by jt.id,jt.source_id,jt.organization_id
  ), verification as (
    select count(*) as rows_count,
      count(distinct tenancy_id) as tenancies_count,
      count(distinct property_id) as properties_count,
      count(distinct unit_id) as units_count,
      count(*) filter (where tenancy_status='scheduled') as scheduled_count,
      count(*) filter (where agreement_sha256 is not null) as clean_agreements_count,
      (select count(*) from opening_ledger) as opening_count,
      (select count(*) from opening_ledger where reversed) as reversed_openings_count,
      bool_and(linked and case when coalesce(expected_opening_minor::numeric,0)=0
        then (select count(*) from opening_ledger x where x.source_id=o.tenancy_id)=0
        else (select count(*) from opening_ledger x where x.source_id=o.tenancy_id and x.entry_count>=2
          and x.net=0 and x.receivable=expected_opening_minor::numeric)=1
      end) as proved
    from outcomes o
  ), proof as (
    select jsonb_build_object(
      'validationReceiptId',s.validation_receipt_id,'importJobId',s.job_id,'validationHash',s.validation_hash,
      'sourceVersionId',s.source_document_version_id,'sourceSha256',s.source_sha256,
      'commitAuditId',s.audit_id,'reportDocumentId',s.report_id,'committedAt',s.committed_at,
      'committed',s.committed,'properties',v.properties_count,'units',v.units_count,
      'tenancies',v.tenancies_count,'scheduledTenancies',v.scheduled_count,
      'cleanAgreements',v.clean_agreements_count,'openingBalances',v.opening_count,
      'reversedOpeningBalances',v.reversed_openings_count
    ) as summary
    from source s cross join verification v
    where v.proved and v.rows_count>0 and v.rows_count=v.tenancies_count
      and v.tenancies_count=(s.committed->>'tenancies')::numeric
      and v.opening_count=(s.committed->>'openingBalances')::numeric
  )
  select summary||jsonb_build_object(
    'proofHash',encode(sha256(convert_to(jsonb_build_object('summary',summary,
      'outcomes',(select jsonb_agg(to_jsonb(o) order by o.row_number) from outcomes o),
      'openingLedger',(select coalesce(jsonb_agg(to_jsonb(j) order by j.id),'[]'::jsonb) from opening_ledger j)
    )::text,'UTF8')),'hex')
  ) from proof
$$;
revoke all on function private.assisted_cutover_proof(uuid,uuid) from public,anon,authenticated,service_role;

create function public.get_assisted_cutover_review(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_claim private.assisted_workspace_claims%rowtype;
  v_current jsonb;
  v_saved private.assisted_cutover_reviews%rowtype;
  v_open boolean;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  select * into v_claim from private.assisted_workspace_claims c where c.organization_id=p_organization_id;
  if not found then return jsonb_build_object('proof',null,'latestReview',null); end if;

  select a.status='validation_handoff' and a.expires_at>now() and o.status in ('trial','active') into v_open
  from private.enterprise_assessments a join public.organizations o on o.id=p_organization_id
  where a.id=v_claim.assessment_id;
  if v_open then
    v_current:=private.assisted_cutover_proof(p_organization_id,v_claim.assessment_id);
  end if;
  select * into v_saved from private.assisted_cutover_reviews r
  where r.assessment_id=v_claim.assessment_id and r.organization_id=p_organization_id
  order by r.recorded_at desc,r.id desc limit 1;
  return jsonb_build_object(
    'proof',v_current,
    'latestReview',case when v_saved.id is not null then jsonb_build_object(
      'reviewId',v_saved.id,'recordedAt',v_saved.recorded_at,'proofHash',v_saved.proof_hash,
      'current',coalesce(v_current->>'proofHash'=v_saved.proof_hash,false)
    ) end
  );
end;
$$;
revoke all on function public.get_assisted_cutover_review(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_assisted_cutover_review(uuid) to authenticated;

create function public.record_assisted_cutover_review(
  p_organization_id uuid,p_assessment_id uuid,p_validation_receipt_id uuid,p_expected_proof_hash text,
  p_review_confirmed boolean,p_operation_key uuid
) returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_claim private.assisted_workspace_claims%rowtype;
  v_proof jsonb;
  v_saved private.assisted_cutover_reviews%rowtype;
  v_response jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_review_confirmed is distinct from true or p_assessment_id is null or p_operation_key is null
    or p_validation_receipt_id is null or coalesce(p_expected_proof_hash,'') !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='22023',message='ASSISTED_CUTOVER_REVIEW_CONFIRMATION_REQUIRED';
  end if;
  perform 1 from private.enterprise_assessments a where a.id=p_assessment_id for share;
  select * into v_claim from private.assisted_workspace_claims c where c.organization_id=p_organization_id
    and c.assessment_id=p_assessment_id for update;
  if not found then raise exception using errcode='42501',message='ASSISTED_ASSESSMENT_UNAVAILABLE'; end if;

  select * into v_saved from private.assisted_cutover_reviews r where r.organization_id=p_organization_id
    and r.recorded_by=(select auth.uid()) and r.operation_key=p_operation_key;
  if found then
    if v_saved.assessment_id<>p_assessment_id or v_saved.validation_receipt_id<>p_validation_receipt_id
      or v_saved.proof_hash<>p_expected_proof_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('reviewId',v_saved.id,'recordedAt',v_saved.recorded_at);
  end if;
  if not exists (select 1 from private.enterprise_assessments a join public.organizations o on o.id=p_organization_id
    where a.id=p_assessment_id and a.status='validation_handoff' and a.expires_at>now() and o.status in ('trial','active')) then
    raise exception using errcode='55000',message='ASSISTED_CUTOVER_REVIEW_UNAVAILABLE';
  end if;

  perform 1 from public.import_jobs j join private.assisted_validation_receipts r
    on r.import_job_id=j.id and r.organization_id=j.organization_id
  where j.organization_id=p_organization_id and r.id=p_validation_receipt_id
    and r.assessment_id=p_assessment_id and r.revision=v_claim.revision for share of j;
  if not found then raise exception using errcode='55000',message='ASSISTED_CUTOVER_PROOF_CHANGED'; end if;
  v_proof:=private.assisted_cutover_proof(p_organization_id,p_assessment_id);
  if v_proof->>'proofHash' is distinct from p_expected_proof_hash
    or v_proof->>'validationReceiptId' is distinct from p_validation_receipt_id::text then
    raise exception using errcode='55000',message='ASSISTED_CUTOVER_PROOF_CHANGED';
  end if;

  insert into private.assisted_cutover_reviews(assessment_id,organization_id,validation_receipt_id,
    proof_hash,proof_summary,recorded_by,operation_key)
  values(p_assessment_id,p_organization_id,p_validation_receipt_id,p_expected_proof_hash,
    v_proof,auth.uid(),p_operation_key) returning * into v_saved;
  v_response:=jsonb_build_object('reviewId',v_saved.id,'recordedAt',v_saved.recorded_at);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values(p_organization_id,auth.uid(),'user','assisted_implementation.cutover_review_recorded',
    'assisted_implementation',p_assessment_id,p_operation_key,
    v_response||jsonb_build_object('validationReceiptId',p_validation_receipt_id,'proofHash',p_expected_proof_hash));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values(p_organization_id,'assisted_implementation.cutover_review_recorded','assisted_implementation',
    p_assessment_id,p_operation_key,v_response);
  return v_response;
end;
$$;
revoke all on function public.record_assisted_cutover_review(uuid,uuid,uuid,text,boolean,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.record_assisted_cutover_review(uuid,uuid,uuid,text,boolean,uuid) to authenticated;

create or replace function public.get_assessment_workspace_progress(p_assessment_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  v_actor private.platform_actors%rowtype:=private.enterprise_assessment_actor();
  v_result jsonb;
begin
  select jsonb_build_object('claimedAt',c.claimed_at,'validationRecordedAt',r.recorded_at,
    'validationCurrent',case when r.id is not null then j.status='ready' and j.validation_hash is not distinct from r.validation_hash end,
    'cutoverReviewedAt',(select x.recorded_at from private.assisted_cutover_reviews x
      where x.assessment_id=c.assessment_id and x.organization_id=c.organization_id
      order by x.recorded_at desc,x.id desc limit 1)
  ) into v_result
  from private.enterprise_assessments a
  left join private.assisted_workspace_claims c on c.assessment_id=a.id
  left join private.assisted_validation_receipts r on r.assessment_id=c.assessment_id
    and r.organization_id=c.organization_id and r.revision=c.revision
  left join public.import_jobs j on j.id=r.import_job_id and j.organization_id=r.organization_id
  where a.id=p_assessment_id and (v_actor.platform_role='platform_admin' or a.assigned_actor_id=v_actor.id);
  if not found then raise exception using errcode='P0002',message='ASSESSMENT_NOT_FOUND'; end if;
  return v_result;
end;
$$;

commit;
