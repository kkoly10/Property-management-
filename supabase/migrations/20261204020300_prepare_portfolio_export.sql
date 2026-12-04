begin;

-- A bounded single-statement snapshot. The authorized original bytes remain in the
-- existing Storage bucket and are opened through the authenticated user's RLS.
create function public.prepare_portfolio_export(p_organization_id uuid, p_include_originals boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_export_id uuid := gen_random_uuid();
  v_now timestamptz := statement_timestamp();
  v_snapshot_text text;
  v_snapshot_digest text;
  v_records_count integer;
  v_document_bytes bigint;
  v_pinned_files jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_include_originals is null then
    raise exception using errcode='22023', message='PORTFOLIO_EXPORT_INVALID_FORMAT';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('portfolio_export:' || p_organization_id::text, 0));
  if exists (select 1 from audit.audit_events a where a.organization_id=p_organization_id
    and a.actor_user_id=(select auth.uid()) and a.action_code='portfolio_export.snapshot_prepared'
    and a.occurred_at>clock_timestamp()-interval '15 seconds') then
    raise exception using errcode='55000', message='PORTFOLIO_EXPORT_RATE_LIMITED';
  end if;

  with document_versions as materialized (
    select dv.id, dv.document_id, dv.version_number, dv.original_filename, dv.mime_type,
      dv.sha256_hex, dv.size_bytes, dv.upload_status, dv.uploaded_at, dv.storage_path
    from public.document_versions dv
    where dv.organization_id=p_organization_id and dv.storage_bucket='private-documents'
      and private.can_read_document_version(dv.id)
    limit 10001
  ), pinned_files as materialized (
    select id, storage_path, original_filename, lower(sha256_hex) as sha256, size_bytes from document_versions
    where p_include_originals and upload_status='clean'
    order by id limit 97
  ), business_rows as materialized (
    select 'organization' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.display_name, t.slug, t.headquarters_country_code, t.default_locale, t.default_time_zone,
        t.customer_path, t.status, t.created_at
      from public.organizations t where t.id=p_organization_id limit 10001) q
    union all
    select 'entities' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.legal_name, t.display_name, t.country_code, t.entity_type, t.status
      from public.operating_entities t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'books' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.operating_entity_id, t.name, t.functional_currency_code, t.status, t.first_posted_at
      from public.accounting_books t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'properties' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.operating_entity_id, t.accounting_book_id, t.name, t.property_type, t.country_code,
        t.subdivision_code, t.locality, t.postal_code, t.address_line1, t.address_line2, t.time_zone,
        t.status, t.archived_at
      from public.properties t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'buildings' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.property_id, t.code, t.name
      from public.buildings t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'units' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.property_id, t.building_id, t.unit_code, t.unit_type, t.bedrooms, t.bathrooms,
        t.square_feet, t.operational_status, t.archived_at
      from public.units t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'households' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.display_name, t.status, t.created_at
      from public.households t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'people' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.first_name, t.last_name, t.email, t.phone_e164, t.locale, t.archived_at
      from public.people t where t.organization_id=p_organization_id and exists (select 1 from public.household_members m where m.organization_id=t.organization_id and m.person_id=t.id) limit 10001) q
    union all
    select 'household_members' as dataset,q.household_id::text || ':' || q.person_id::text || ':' || q.starts_on::text as row_key,to_jsonb(q) as row_data
    from (select t.household_id, t.person_id, t.is_primary_contact, t.is_financially_responsible, t.starts_on,
        t.ends_on
      from public.household_members t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'leases' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.property_id, t.unit_id, t.household_id, t.source, t.start_date, t.end_date,
        t.rent_amount_minor::text as rent_amount_minor, t.currency_code, t.rent_frequency, t.status,
        t.executed_at, t.supersedes_lease_id
      from public.leases t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'tenancies' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.property_id, t.unit_id, t.household_id, t.lease_id, t.receivable_account_id,
        t.possession_start, t.possession_end, t.status
      from public.tenancies t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'receivable_accounts' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.accounting_book_id, t.public_reference, t.currency_code, t.status, t.opened_at,
        t.closed_at
      from public.receivable_accounts t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'owner_entities' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.display_name, t.entity_type, t.email, t.phone_e164, t.status
      from public.owner_entities t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'ownership_interests' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.owner_entity_id, t.property_id, t.ownership_fraction::text as ownership_fraction,
        t.effective_from, t.effective_to
      from public.ownership_interests t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'ledger_accounts' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.accounting_book_id, t.account_code, t.account_name, t.account_class, t.normal_balance,
        t.status
      from public.ledger_accounts t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'journal_transactions' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.operating_entity_id, t.accounting_book_id, t.transaction_type, t.effective_date,
        t.posted_at, t.source_type, t.source_id, t.currency_code, t.reversal_of_transaction_id
      from public.journal_transactions t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'journal_entries' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.journal_transaction_id, t.accounting_book_id, t.ledger_account_id, t.debit_minor::text as
        debit_minor, t.credit_minor::text as credit_minor, t.property_id, t.unit_id, t.tenancy_id,
        t.receivable_account_id
      from public.journal_entries t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'charges' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.accounting_book_id, t.receivable_account_id, t.tenancy_id, t.charge_schedule_id,
        t.charge_type, t.due_date, t.amount_minor::text as amount_minor, t.currency_code, t.status,
        t.journal_transaction_id, t.voided_by_transaction_id
      from public.charges t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'payments' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.operating_entity_id, t.accounting_book_id, t.receivable_account_id, t.tenancy_id,
        t.public_reference, t.payment_source, t.amount_minor::text as amount_minor, t.currency_code,
        t.status, t.reconciliation_status, t.received_at, t.journal_transaction_id, t.reversal_payment_id,
        t.receipt_document_id
      from public.payments t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'payment_allocations' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.payment_id, t.charge_id, t.amount_minor::text as amount_minor, t.allocated_at,
        t.reversed_at
      from public.payment_allocations t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'deposits' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.tenancy_id, t.version, t.kind, t.amount_minor::text as amount_minor, t.currency_code,
        t.effective_on, t.target_id, t.evidence_version_id, t.recorded_at
      from private.tenancy_deposit_entries t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'documents' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.property_id, t.unit_id, t.tenancy_id, t.document_type, t.title, t.source, t.status,
        t.effective_from, t.effective_to
      from public.documents t where t.organization_id=p_organization_id limit 10001) q
    union all
    select 'audit_history' as dataset,q.id::text as row_key,to_jsonb(q) as row_data
    from (select t.id, t.actor_type, t.action_code, t.resource_type, t.resource_id, t.correlation_id, t.occurred_at
      from audit.audit_events t where t.organization_id=p_organization_id and t.action_code<>'portfolio_export.snapshot_prepared' limit 10001) q
    union all
    select 'document_versions',v.id::text,
      jsonb_build_object('id',v.id,'document_id',v.document_id,'version_number',v.version_number,
        'original_filename',v.original_filename,'mime_type',v.mime_type,'size_bytes',v.size_bytes,
        'sha256',lower(v.sha256_hex),'upload_status',v.upload_status,'uploaded_at',v.uploaded_at,
        'original_included',p_include_originals and v.upload_status='clean')
    from document_versions v
    limit 10001
  ), datasets as (
    select dataset,jsonb_agg(row_data order by row_key) as entries from business_rows group by dataset
  )
  select
    jsonb_build_object(
      'formatVersion',1,'exportId',v_export_id,'organizationId',p_organization_id,'snapshotAt',v_now,
      'originalsRequested',p_include_originals,
      'datasets',(select jsonb_object_agg(expected.name,coalesce(d.entries,'[]'::jsonb))
        from unnest(array[
          'organization','entities','books','properties','buildings',
          'units','households','people','household_members','leases',
          'tenancies','receivable_accounts','owner_entities','ownership_interests','ledger_accounts',
          'journal_transactions','journal_entries','charges','payments','payment_allocations',
          'deposits','documents','audit_history','document_versions']) expected(name)
        left join datasets d on d.dataset=expected.name)
    )::text,
    (select count(*) from business_rows),
    coalesce((select sum(size_bytes) from pinned_files),0),
    coalesce((select jsonb_agg(jsonb_build_object('versionId',id,'path',storage_path,
      'originalFilename',original_filename,'sha256',sha256,'sizeBytes',size_bytes) order by id) from pinned_files),'[]'::jsonb)
  into v_snapshot_text,v_records_count,v_document_bytes,v_pinned_files;

  if v_records_count>10000 or octet_length(v_snapshot_text)>5242880 then
    raise exception using errcode='54000',message='PORTFOLIO_EXPORT_RECORD_LIMIT';
  end if;
  if jsonb_array_length(v_pinned_files)>96 or v_document_bytes>33554432 then
    raise exception using errcode='54000',message='PORTFOLIO_EXPORT_ORIGINAL_LIMIT';
  end if;

  v_snapshot_digest:=encode(sha256(convert_to(v_snapshot_text,'UTF8')),'hex');
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,
    resource_id,correlation_id,after_data)
  values(p_organization_id,auth.uid(),'user','portfolio_export.snapshot_prepared','portfolio_export',
    v_export_id,v_export_id,jsonb_build_object(
      'recordCount',v_records_count,'snapshotSha256',v_snapshot_digest,'originalsRequested',p_include_originals,
      'versionIds',coalesce((select jsonb_agg(f.value->>'versionId' order by f.ordinality)
        from jsonb_array_elements(v_pinned_files) with ordinality f),'[]'::jsonb)
    ));

  return jsonb_build_object('exportId',v_export_id,'snapshotText',v_snapshot_text,'snapshotSha256',v_snapshot_digest,
    'files',v_pinned_files);
end;
$$;
revoke all on function public.prepare_portfolio_export(uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.prepare_portfolio_export(uuid,boolean) to authenticated;

-- Recheck after the server has staged and hashed every file, so a revoked owner
-- or a document moved back into quarantine cannot receive the package.
create function public.authorize_portfolio_export_download(
  p_organization_id uuid,p_export_id uuid,p_snapshot_sha256 text
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_version_ids jsonb;
  v_eligible integer;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  select a.after_data->'versionIds' into v_version_ids from audit.audit_events a
    where a.organization_id=p_organization_id and a.actor_user_id=(select auth.uid())
      and a.action_code='portfolio_export.snapshot_prepared' and a.resource_id=p_export_id
      and a.after_data->>'snapshotSha256'=p_snapshot_sha256
      and a.occurred_at>clock_timestamp()-interval '2 minutes';
  if not found then return false; end if;

  select count(*) into v_eligible
    from jsonb_array_elements_text(v_version_ids) pinned(version_id)
    join public.document_versions dv on dv.id=pinned.version_id::uuid and dv.organization_id=p_organization_id
    where dv.storage_bucket='private-documents' and dv.upload_status='clean'
      and private.can_read_document_version(dv.id);
  return v_eligible=jsonb_array_length(v_version_ids);
end;
$$;
revoke all on function public.authorize_portfolio_export_download(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.authorize_portfolio_export_download(uuid,uuid,text) to authenticated;

commit;
