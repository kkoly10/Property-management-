begin;

alter table private.authority_write_locks
  drop constraint authority_write_locks_scope_check,
  add check (scope in ('staff','property_ownership','signed_document'));

create or replace function private.guard_application_agreement_pdf_replacement()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_document_type text;
begin
  select d.document_type into v_document_type from public.documents d
  where d.organization_id=new.organization_id and d.id=new.document_id for no key update;
  if exists(select 1 from private.rental_agreement_application_links l
    join private.rental_agreements a on a.id=l.agreement_id
    join public.document_versions v on v.id=a.source_version_id and v.organization_id=a.organization_id
    where a.organization_id=new.organization_id and v.document_id=new.document_id and l.approved_terms_sha256 is not null
      and (a.status='executed' or (a.status='open' and a.expires_at>clock_timestamp()))) then
    raise exception using errcode='23514',message='APPLICATION_AGREEMENT_PDF_LOCKED';
  end if;
  if v_document_type in ('signed_lease','lease') then
    -- Write the shared marker so a reviewer on an older transaction snapshot
    -- cannot continue with a version no longer current.
    perform private.lock_authority_write('signed_document',new.document_id);
  end if;
  return new;
end;
$$;

-- Preserve the property-local dates from 20720 and the exact hash and
-- response of versionless requests. New direct lease reviews submit a version.
create or replace function public.activate_existing_lease(
  p_organization_id uuid,
  p_property_id uuid,
  p_unit_id uuid,
  p_household jsonb,
  p_lease jsonb,
  p_opening_balance_minor bigint,
  p_first_charge_due_date date,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_property public.properties%rowtype;
  v_unit public.units%rowtype;
  v_book public.accounting_books%rowtype;
  v_member jsonb;
  v_household_id uuid := gen_random_uuid();
  v_person_id uuid;
  v_lease_id uuid := gen_random_uuid();
  v_receivable_account_id uuid := gen_random_uuid();
  v_tenancy_id uuid := gen_random_uuid();
  v_possession_status public.tenancy_status;
  v_tenancy_event text;
  v_charge_schedule_id uuid := gen_random_uuid();
  v_signed_document_id uuid;
  v_signed_version_id uuid;
  v_selected_version public.document_versions%rowtype;
  v_source text;
  v_external_reference text;
  v_start_date date;
  v_end_date date;
  v_due_date date;
  v_rent_amount_minor bigint;
  v_currency_code char(3);
  v_rent_frequency text;
  v_primary_count integer;
  v_member_count integer;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
  v_ar_account_id uuid;
  v_equity_account_id uuid;
  v_journal_transaction_id uuid;
  v_opening_amount bigint := coalesce(p_opening_balance_minor,0);
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if not private.has_property_access(p_property_id,'lease.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  if p_lease ? 'signedDocumentVersionId' then
    perform private.lock_authority_write('staff',p_organization_id);
    if not private.has_property_access(p_property_id,'lease.manage') then
      raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
    end if;
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;

  select p.* into v_property from public.properties p
  where p.id=p_property_id and p.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='PROPERTY_NOT_FOUND'; end if;
  select u.* into v_unit from public.units u
  where u.id=p_unit_id and u.organization_id=p_organization_id and u.property_id=p_property_id for update;
  if not found then raise exception using errcode='P0002',message='UNIT_NOT_FOUND'; end if;
  if v_unit.operational_status<>'active' then raise exception using errcode='23514',message='UNIT_NOT_ACTIVE'; end if;
  select b.* into v_book from public.accounting_books b
  where b.id=v_property.accounting_book_id and b.organization_id=p_organization_id and b.status='open';
  if not found then raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN'; end if;

  if jsonb_typeof(p_household)<>'object' or jsonb_typeof(p_household->'members')<>'array' then
    raise exception using errcode='23514',message='INVALID_HOUSEHOLD';
  end if;
  if length(trim(coalesce(p_household->>'displayName',''))) not between 1 and 160 then
    raise exception using errcode='23514',message='INVALID_HOUSEHOLD';
  end if;
  v_member_count := jsonb_array_length(p_household->'members');
  if v_member_count not between 1 and 12 then raise exception using errcode='23514',message='INVALID_HOUSEHOLD_MEMBERS'; end if;
  select count(*) into v_primary_count from jsonb_array_elements(p_household->'members') m
  where jsonb_typeof(m->'primaryContact')='boolean' and (m->>'primaryContact')::boolean;
  if v_primary_count<>1 then raise exception using errcode='23514',message='PRIMARY_CONTACT_REQUIRED'; end if;
  if exists(
    select 1 from jsonb_array_elements(p_household->'members') m
    where nullif(trim(coalesce(m->>'email','')),'') is not null
    group by lower(trim(m->>'email')) having count(*)>1
  ) then raise exception using errcode='23505',message='DUPLICATE_HOUSEHOLD_EMAIL'; end if;

  if jsonb_typeof(p_lease)<>'object' then raise exception using errcode='23514',message='INVALID_LEASE'; end if;
  v_source := p_lease->>'source';
  v_external_reference := nullif(trim(coalesce(p_lease->>'externalReference','')),'');
  v_currency_code := p_lease->>'currencyCode';
  v_rent_frequency := p_lease->>'rentFrequency';
  if v_source not in ('operator_supplied','imported') then raise exception using errcode='23514',message='INVALID_LEASE_SOURCE'; end if;
  if coalesce(p_lease->>'rentAmountMinor','') !~ '^[0-9]+$' then raise exception using errcode='23514',message='INVALID_RENT_AMOUNT'; end if;
  v_rent_amount_minor := (p_lease->>'rentAmountMinor')::bigint;
  if v_rent_amount_minor>9007199254740991 then raise exception using errcode='22003',message='RENT_AMOUNT_OUT_OF_RANGE'; end if;
  if v_currency_code not in ('USD','CAD','MXN') then raise exception using errcode='23514',message='INVALID_CURRENCY'; end if;
  if v_currency_code<>v_book.functional_currency_code then raise exception using errcode='23514',message='CURRENCY_MISMATCH'; end if;
  if v_rent_frequency not in ('weekly','biweekly','monthly','quarterly','semiannual','annual','custom') then
    raise exception using errcode='23514',message='INVALID_RENT_FREQUENCY';
  end if;
  begin
    v_start_date := (p_lease->>'startDate')::date;
    v_end_date := nullif(p_lease->>'endDate','')::date;
    v_signed_document_id := (p_lease->>'signedDocumentId')::uuid;
    v_signed_version_id := (p_lease->>'signedDocumentVersionId')::uuid;
  exception when others then
    raise exception using errcode='22007',message='INVALID_LEASE_DATE_OR_DOCUMENT';
  end;
  if v_end_date is not null and v_end_date<v_start_date then raise exception using errcode='23514',message='INVALID_LEASE_DATES'; end if;
  if v_end_date is not null and v_end_date<(now() at time zone v_property.time_zone)::date then raise exception using errcode='23514',message='LEASE_ALREADY_ENDED'; end if;
  v_due_date := coalesce(p_first_charge_due_date,v_start_date);
  if v_due_date<v_start_date or (v_end_date is not null and v_due_date>v_end_date) then
    raise exception using errcode='23514',message='FIRST_CHARGE_DATE_OUTSIDE_LEASE';
  end if;
  if v_opening_amount<>0 and not private.has_property_access(p_property_id,'finance.manage') then
    raise exception using errcode='42501',message='FINANCE_PERMISSION_REQUIRED';
  end if;
  if v_opening_amount not between -9007199254740991 and 9007199254740991 then
    raise exception using errcode='22003',message='OPENING_BALANCE_OUT_OF_RANGE';
  end if;
  if v_external_reference is not null and length(v_external_reference)>120 then
    raise exception using errcode='22001',message='EXTERNAL_REFERENCE_TOO_LONG';
  end if;

  v_request_hash := encode(sha256(convert_to(concat_ws('|',p_organization_id,p_property_id,p_unit_id,p_household::text,p_lease::text,v_opening_amount,p_first_charge_due_date),'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='ActivateExistingLease' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  -- The document-version insert guard takes this same parent lock, so read
  -- the latest version after acquiring it. Hold the selected row against scan
  -- changes until the same transaction attaches the document and pins it.
  perform 1 from public.documents d
  where d.id=v_signed_document_id and d.organization_id=p_organization_id
    and d.property_id=p_property_id and (d.unit_id is null or d.unit_id=p_unit_id)
    and d.status='active' and d.tenancy_id is null and d.document_type in ('signed_lease','lease')
  for update;
  if not found then
    raise exception using errcode='23514',message='SIGNED_DOCUMENT_NOT_READY';
  end if;

  if p_lease ? 'signedDocumentVersionId' then
    perform private.lock_authority_write('signed_document',v_signed_document_id);
    if v_signed_version_id is null
      or not (private.has_property_access(p_property_id,'documents.read')
        or private.has_property_access(p_property_id,'documents.manage')) then
      raise exception using errcode='23514',message='SIGNED_DOCUMENT_NOT_READY';
    end if;
    select dv.* into v_selected_version from public.document_versions dv
    where dv.id=v_signed_version_id and dv.document_id=v_signed_document_id and dv.organization_id=p_organization_id
      and dv.upload_status='clean' and dv.storage_bucket='private-documents' and dv.mime_type='application/pdf'
    for share;
    if not found then raise exception using errcode='23514',message='SIGNED_DOCUMENT_NOT_READY'; end if;
    if exists(select 1 from public.document_versions dv
      where dv.organization_id=p_organization_id and dv.document_id=v_signed_document_id
        and dv.version_number>v_selected_version.version_number) then
      raise exception using errcode='23514',message='SIGNED_DOCUMENT_VERSION_CHANGED';
    end if;
  elsif not exists(select 1 from public.document_versions dv
    where dv.document_id=v_signed_document_id and dv.organization_id=p_organization_id and dv.upload_status='clean') then
    -- Older callers can have already checked and pinned the version outside
    -- this call, or replay a receipt that has no version field.
    raise exception using errcode='23514',message='SIGNED_DOCUMENT_NOT_READY';
  end if;

  if exists(
    select 1 from public.tenancies t
    where t.unit_id=p_unit_id and t.status in ('scheduled','active','notice_given','move_out_in_progress')
      and daterange(t.possession_start,coalesce(t.possession_end,'infinity'::date),'[]')
        && daterange(v_start_date,coalesce(v_end_date,'infinity'::date),'[]')
  ) then raise exception using errcode='23P01',message='TENANCY_OVERLAP'; end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'ActivateExistingLease',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  insert into public.households(id,organization_id,display_name,status)
  values (v_household_id,p_organization_id,trim(p_household->>'displayName'),'resident');
  for v_member in select value from jsonb_array_elements(p_household->'members') loop
    if jsonb_typeof(v_member)<>'object'
      or length(trim(coalesce(v_member->>'firstName',''))) not between 1 and 100
      or length(trim(coalesce(v_member->>'lastName',''))) not between 1 and 100
      or jsonb_typeof(v_member->'primaryContact')<>'boolean'
      or jsonb_typeof(v_member->'financiallyResponsible')<>'boolean'
      or (nullif(trim(coalesce(v_member->>'email','')),'') is not null and trim(v_member->>'email') !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
      or (nullif(trim(coalesce(v_member->>'phoneE164','')),'') is not null and trim(v_member->>'phoneE164') !~ '^\+[1-9][0-9]{7,14}$')
    then raise exception using errcode='23514',message='INVALID_HOUSEHOLD_MEMBER'; end if;
    insert into public.people(organization_id,first_name,last_name,email,phone_e164)
    values (
      p_organization_id,trim(v_member->>'firstName'),trim(v_member->>'lastName'),
      nullif(lower(trim(coalesce(v_member->>'email',''))),''),nullif(trim(coalesce(v_member->>'phoneE164','')),'')
    ) returning id into v_person_id;
    insert into public.household_members(organization_id,household_id,person_id,is_primary_contact,is_financially_responsible,starts_on)
    values (p_organization_id,v_household_id,v_person_id,(v_member->>'primaryContact')::boolean,(v_member->>'financiallyResponsible')::boolean,v_start_date);
  end loop;

  insert into public.leases(
    id,organization_id,property_id,unit_id,household_id,country_profile_id,source,external_reference,
    start_date,end_date,rent_amount_minor,currency_code,rent_frequency,status,executed_at,created_by,signed_document_version_id
  ) values (
    v_lease_id,p_organization_id,p_property_id,p_unit_id,v_household_id,v_property.country_profile_id,v_source,v_external_reference,
    v_start_date,v_end_date,v_rent_amount_minor,v_currency_code,v_rent_frequency,'active',now(),v_actor_id,v_signed_version_id
  );
  insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code)
  values (v_receivable_account_id,p_organization_id,v_property.accounting_book_id,'TEN-'||upper(substr(replace(v_tenancy_id::text,'-',''),1,12)),v_currency_code);
  insert into public.tenancies(
    id,organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,possession_end,status
  ) values (
    v_tenancy_id,p_organization_id,p_property_id,p_unit_id,v_household_id,v_lease_id,v_receivable_account_id,
    v_start_date,v_end_date,case when v_start_date>(now() at time zone v_property.time_zone)::date then 'scheduled'::public.tenancy_status else 'active'::public.tenancy_status end
  ) returning status into v_possession_status;
  v_tenancy_event:=case when v_possession_status='scheduled' then 'tenancy.scheduled' else 'tenancy.activated' end;
  insert into public.charge_schedules(
    id,organization_id,accounting_book_id,tenancy_id,receivable_account_id,charge_type,amount_minor,currency_code,
    cadence,due_day,starts_on,ends_on,next_run_on,status
  ) values (
    v_charge_schedule_id,p_organization_id,v_property.accounting_book_id,v_tenancy_id,v_receivable_account_id,'rent',v_rent_amount_minor,v_currency_code,
    v_rent_frequency,extract(day from v_due_date)::smallint,v_due_date,v_end_date,v_due_date,'active'
  );
  update public.documents set tenancy_id=v_tenancy_id,operator_supplied_unverified=true where id=v_signed_document_id;

  if v_opening_amount<>0 then
    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
    values (p_organization_id,v_property.accounting_book_id,'1100','Accounts receivable','asset','debit')
    on conflict (accounting_book_id,account_code) do update set account_name=excluded.account_name
    returning id into v_ar_account_id;
    insert into public.ledger_accounts(organization_id,accounting_book_id,account_code,account_name,account_class,normal_balance)
    values (p_organization_id,v_property.accounting_book_id,'3900','Opening balance equity','equity','credit')
    on conflict (accounting_book_id,account_code) do update set account_name=excluded.account_name
    returning id into v_equity_account_id;
    insert into public.journal_transactions(
      organization_id,operating_entity_id,accounting_book_id,transaction_type,effective_date,source_type,source_id,
      idempotency_key,currency_code,correlation_id,created_by,metadata
    ) values (
      p_organization_id,v_property.operating_entity_id,v_property.accounting_book_id,'opening_balance',(now() at time zone v_property.time_zone)::date,'tenancy',v_tenancy_id,
      'opening:'||p_idempotency_key,v_currency_code,v_correlation_id,v_actor_id,jsonb_build_object('signedDocumentId',v_signed_document_id)
    ) returning id into v_journal_transaction_id;
    if v_opening_amount>0 then
      insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
      values (v_journal_transaction_id,p_organization_id,v_property.accounting_book_id,v_ar_account_id,v_opening_amount,p_property_id,p_unit_id,v_tenancy_id,v_receivable_account_id,'Opening resident balance');
      insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
      values (v_journal_transaction_id,p_organization_id,v_property.accounting_book_id,v_equity_account_id,v_opening_amount,p_property_id,p_unit_id,v_tenancy_id,v_receivable_account_id,'Opening resident balance offset');
    else
      insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,debit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
      values (v_journal_transaction_id,p_organization_id,v_property.accounting_book_id,v_equity_account_id,abs(v_opening_amount),p_property_id,p_unit_id,v_tenancy_id,v_receivable_account_id,'Opening resident credit offset');
      insert into public.journal_entries(journal_transaction_id,organization_id,accounting_book_id,ledger_account_id,credit_minor,property_id,unit_id,tenancy_id,receivable_account_id,memo)
      values (v_journal_transaction_id,p_organization_id,v_property.accounting_book_id,v_ar_account_id,abs(v_opening_amount),p_property_id,p_unit_id,v_tenancy_id,v_receivable_account_id,'Opening resident credit');
    end if;
  end if;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data) values
    (p_organization_id,v_actor_id,'user','lease.recorded','lease',v_lease_id,v_correlation_id,jsonb_build_object('source',v_source,'signedDocumentId',v_signed_document_id,'operatorSuppliedUnverified',true)
      ||jsonb_strip_nulls(jsonb_build_object('signedDocumentVersionId',v_signed_version_id))),
    (p_organization_id,v_actor_id,'user',v_tenancy_event,'tenancy',v_tenancy_id,v_correlation_id,jsonb_build_object('householdId',v_household_id,'unitId',p_unit_id,'receivableAccountId',v_receivable_account_id)),
    (p_organization_id,v_actor_id,'user','charge_schedule.created','charge_schedule',v_charge_schedule_id,v_correlation_id,jsonb_build_object('tenancyId',v_tenancy_id,'amountMinor',v_rent_amount_minor,'currencyCode',v_currency_code));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload) values
    (p_organization_id,'lease.recorded','lease',v_lease_id,v_correlation_id,jsonb_build_object('leaseId',v_lease_id,'tenancyId',v_tenancy_id)),
    (p_organization_id,v_tenancy_event,'tenancy',v_tenancy_id,v_correlation_id,jsonb_build_object('tenancyId',v_tenancy_id,'householdId',v_household_id,'receivableAccountId',v_receivable_account_id)),
    (p_organization_id,'charge_schedule.created','charge_schedule',v_charge_schedule_id,v_correlation_id,jsonb_build_object('chargeScheduleId',v_charge_schedule_id,'tenancyId',v_tenancy_id));
  if v_opening_amount<>0 then
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (p_organization_id,v_actor_id,'user','opening_balance.posted','journal_transaction',v_journal_transaction_id,v_correlation_id,jsonb_build_object('tenancyId',v_tenancy_id,'amountMinor',v_opening_amount,'currencyCode',v_currency_code));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'opening_balance.posted','journal_transaction',v_journal_transaction_id,v_correlation_id,jsonb_build_object('journalTransactionId',v_journal_transaction_id,'tenancyId',v_tenancy_id));
  end if;

  v_response := jsonb_build_object(
    'householdId',v_household_id,'leaseId',v_lease_id,'tenancyId',v_tenancy_id,
    'receivableAccountId',v_receivable_account_id,'chargeScheduleId',v_charge_schedule_id,'possessionStatus',v_possession_status
  )||jsonb_strip_nulls(jsonb_build_object('signedDocumentVersionId',v_signed_version_id));
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='tenancy',resource_id=v_tenancy_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='ActivateExistingLease' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;

commit;
