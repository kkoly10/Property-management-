begin;

create or replace function public.send_rental_application_agreement(
  p_organization_id uuid,p_application_id uuid,p_setup_id uuid,p_expected_application_version integer,
  p_expected_setup_revision integer,p_agreement_id uuid,p_document_version_id uuid,p_valid_days integer,
  p_landlord_authority_confirmed boolean,p_terms_confirmed boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_app public.rental_applications%rowtype;
  v_setup private.homeowner_lease_setups%rowtype;
  v_unit public.units%rowtype;
  v_version public.document_versions%rowtype;
  v_document public.documents%rowtype;
  v_existing private.rental_agreement_application_links%rowtype;
  v_prior private.rental_agreements%rowtype;
  v_email text;
  v_recipient uuid;
  v_required text[];
  v_co_lessees uuid[];
  v_digest text;
  v_hash text;
  v_token text;
  v_expiry timestamptz;
  v_now timestamptz;
  v_job uuid;
  v_local date;
  v_start date;
  v_end date;
  v_due date;
  v_currency text;
  v_locale text;
  v_property_name text;
begin
  perform private.enter_organization_context(p_organization_id);
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then raise exception using errcode='42501',message='MFA_REQUIRED'; end if;
  if p_agreement_id is null or p_setup_id is null or p_document_version_id is null or p_valid_days is null
    or p_valid_days not between 1 and 30 or coalesce(p_expected_application_version,0)<1 or coalesce(p_expected_setup_revision,0)<1
    or p_landlord_authority_confirmed is distinct from true or p_terms_confirmed is distinct from true then
    raise exception using errcode='22023',message='INVALID_APPLICATION_SIGNING_SETUP';
  end if;
  v_setup:=private.require_application_signing_setup(p_organization_id,p_application_id);
  select * into strict v_unit from public.units u where u.id=v_setup.unit_id and u.organization_id=p_organization_id for update;
  select * into strict v_app from public.rental_applications a where a.id=p_application_id for update;
  v_setup:=private.require_application_signing_setup(p_organization_id,p_application_id);
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_application_id,p_setup_id,p_expected_application_version,
    p_expected_setup_revision,p_document_version_id,p_valid_days)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended('rental-agreement-issue:'||p_agreement_id::text,0));
  select * into v_prior from private.rental_agreements a where a.id=p_agreement_id;
  if found then
    select * into v_existing from private.rental_agreement_application_links l where l.agreement_id=p_agreement_id;
    if v_prior.organization_id is distinct from p_organization_id or v_prior.created_by is distinct from v_actor
      or v_prior.issue_hash is distinct from v_hash or v_existing.application_id is distinct from p_application_id then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('agreementId',p_agreement_id,'status',v_prior.status,'replayed',true);
  end if;
  if v_setup.id<>p_setup_id or v_app.version<>p_expected_application_version or v_setup.revision<>p_expected_setup_revision then
    raise exception using errcode='40001',message='APPLICATION_SIGNING_SETUP_CHANGED';
  end if;
  perform private.assert_rental_application_evidence_ready(p_organization_id,p_application_id);
  if exists(select 1 from private.rental_agreement_application_links l join private.rental_agreements a on a.id=l.agreement_id
    where l.setup_id=p_setup_id and (a.status='executed' or (a.status='open' and a.expires_at>clock_timestamp()))) then
    raise exception using errcode='23505',message='APPLICATION_AGREEMENT_ALREADY_OPEN';
  end if;

  select (clock_timestamp() at time zone p.time_zone)::date,b.functional_currency_code,p.name,o.default_locale
  into strict v_local,v_currency,v_property_name,v_locale
  from public.properties p join public.accounting_books b on b.id=p.accounting_book_id and b.organization_id=p.organization_id
  join public.organizations o on o.id=p.organization_id
  where p.id=v_app.property_id and p.organization_id=p_organization_id and p.archived_at is null and p.status<>'archived' and b.status='open';
  begin
    v_start:=(v_setup.draft->>'startDate')::date;
    v_end:=nullif(v_setup.draft->>'endDate','')::date;
    v_due:=(v_setup.draft->>'firstChargeDueDate')::date;
  exception when data_exception then
    raise exception using errcode='22023',message='APPLICATION_AGREEMENT_TERMS_INVALID';
  end;
  v_email:=lower(trim(v_app.email::text));
  select coalesce(array_agg(lower(trim(m->>'email')) order by lower(trim(m->>'email'))),'{}'::text[]) into v_required
    from jsonb_array_elements(v_setup.draft->'members') m where m->'financiallyResponsible'='true'::jsonb;
  if v_start is null or not isfinite(v_start) or v_due is null or not isfinite(v_due)
    or (v_end is not null and (not isfinite(v_end) or v_end<v_start or v_due>v_end))
    or v_due<greatest(v_start,v_local) or v_start<=v_local or v_setup.draft->>'occupancy'<>'future'
    or coalesce(v_setup.draft->>'rentAmount','') !~ '^[0-9]{1,14}([.][0-9]{1,2})?$'
    or coalesce(v_setup.draft->>'openingBalance','') !~ '^-?[0-9]{1,14}([.][0-9]{1,2})?$'
    or (v_setup.draft->>'rentAmount')::numeric*100>9007199254740991
    or abs((v_setup.draft->>'openingBalance')::numeric*100)>9007199254740991
    or (v_setup.draft->>'rentFrequency') not in ('weekly','biweekly','monthly','quarterly','semiannual','annual')
    or length(trim(coalesce(v_setup.draft->>'householdName',''))) not between 1 and 160
    or cardinality(v_required) not between 1 and 8 or not (v_email=any(v_required))
    or cardinality(v_required)<>(select count(distinct e.address) from unnest(v_required) e(address))
    or exists (select 1 from unnest(v_required) e(address)
      where e.address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
    or v_setup.draft->'upload' is distinct from 'null'::jsonb
    or coalesce(v_setup.draft->>'documentVersionId','')<>'' then
    raise exception using errcode='22023',message='APPLICATION_AGREEMENT_TERMS_INVALID';
  end if;
  if exists(select 1 from public.tenancies t where t.organization_id=p_organization_id and t.unit_id=v_unit.id
    and t.status in ('scheduled','active','notice_given','move_out_in_progress')
    and daterange(t.possession_start,t.possession_end,'[]')&&daterange(v_start,v_end,'[]')) then
    raise exception using errcode='23P01',message='APPLICATION_AGREEMENT_TERM_UNAVAILABLE';
  end if;

  select * into v_version from public.document_versions v where v.id=p_document_version_id and v.organization_id=p_organization_id;
  select * into v_document from public.documents d where d.id=v_version.document_id and d.organization_id=p_organization_id for no key update;
  select * into v_version from public.document_versions v where v.id=p_document_version_id
    and v.organization_id=p_organization_id and v.document_id=v_document.id for share;
  if not found or v_version.upload_status<>'clean' or v_version.storage_bucket<>'private-documents'
    or v_version.mime_type<>'application/pdf' or lower(v_version.sha256_hex) !~ '^[a-f0-9]{64}$'
    or v_document.status<>'active' or v_document.document_type<>'rental_agreement_source' or v_document.tenancy_id is not null
    or v_document.property_id is distinct from v_unit.property_id
    or (v_document.unit_id is not null and v_document.unit_id<>v_unit.id) or v_unit.operational_status<>'active'
    or exists(select 1 from public.document_versions v where v.document_id=v_document.id and v.version_number>v_version.version_number)
    or exists(select 1 from private.rental_agreements a
      where a.organization_id=p_organization_id and a.source_version_id=v_version.id
        and (a.status='executed' or (a.status='open' and a.expires_at>clock_timestamp()))) then
    raise exception using errcode='23514',message='AGREEMENT_SOURCE_UNAVAILABLE';
  end if;
  if exists(select 1 from auth.users u where u.id=v_actor and lower(trim(u.email))=v_email) then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_PARTIES';
  end if;
  select u.id into v_recipient from auth.users u where lower(trim(u.email))=v_email and u.email_confirmed_at is not null
    and (select count(*) from auth.users x where lower(trim(x.email))=v_email)=1 for share;

  -- The primary application claimant may be new. Co-lessees use separately
  -- verified existing accounts and never inherit the primary claim token.
  select coalesce(array_agg(candidate.id order by candidate.id),'{}'::uuid[]) into v_co_lessees
  from (
    select u.id from auth.users u left join public.profiles p on p.user_id=u.id
    where lower(trim(u.email))=any(v_required) and lower(trim(u.email))<>v_email and u.id<>v_actor
      and u.email_confirmed_at is not null and coalesce(p.status,'active')='active'
      and (select count(*) from auth.users x where lower(trim(x.email))=lower(trim(u.email)))=1
    order by u.id for share of u
  ) candidate;
  if cardinality(v_co_lessees)<>cardinality(v_required)-1 then
    raise exception using errcode='23514',message='APPLICATION_CO_SIGNERS_UNAVAILABLE';
  end if;

  v_now:=clock_timestamp();
  v_expiry:=least(v_now+make_interval(days=>p_valid_days),((v_start::timestamp) at time zone
    (select p.time_zone from public.properties p where p.id=v_app.property_id)));
  if v_expiry<=v_now then raise exception using errcode='22023',message='APPLICATION_AGREEMENT_TERMS_INVALID'; end if;
  v_digest:=private.application_agreement_terms_digest(v_setup.draft);
  insert into private.rental_agreements(id,organization_id,property_id,unit_id,source_version_id,source_sha256,title,
    property_label,unit_label,created_by,issue_hash,issued_at,expires_at)
    values(p_agreement_id,p_organization_id,v_unit.property_id,v_unit.id,v_version.id,lower(v_version.sha256_hex),v_document.title,
      v_property_name,v_unit.unit_code,v_actor,v_hash,v_now,v_expiry);
  insert into private.rental_agreement_application_links(agreement_id,organization_id,application_id,setup_id,application_version,
    approved_setup_revision,approved_terms_sha256,approved_currency)
    values(p_agreement_id,p_organization_id,p_application_id,p_setup_id,p_expected_application_version,v_setup.revision,v_digest,v_currency);
  insert into private.rental_agreement_signers(agreement_id,user_id,capacity) values(p_agreement_id,v_actor,'landlord');
  if v_recipient is not null then
    insert into private.rental_agreement_signers(agreement_id,user_id,capacity) values(p_agreement_id,v_recipient,'lessee');
  end if;
  insert into private.rental_agreement_signers(agreement_id,user_id,capacity)
    select p_agreement_id,s.id,'lessee' from unnest(v_co_lessees) s(id);
  insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
    select p_organization_id,'rental_agreement_co_lessee_requested',
      case when p.locale in ('en-US','en-CA','es-MX','fr-CA') then p.locale else v_locale end,'email',s.id,
      jsonb_build_object('agreementId',p_agreement_id),'rental-agreement-co-lessee:'||p_agreement_id::text||':'||s.id::text
    from unnest(v_co_lessees) s(id) left join public.profiles p on p.user_id=s.id;
  v_token:=encode(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),'hex');
  insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_address,payload,idempotency_key)
    values(p_organization_id,'rental_agreement_signing_requested',v_locale,'email',v_email,
      jsonb_build_object('agreementId',p_agreement_id,'applicationReference',v_app.public_reference,
        'expiresAt',v_expiry,'signingInvitationToken',v_token),'rental-agreement-invite:'||p_agreement_id::text||':1')
    returning id into v_job;
  insert into private.rental_agreement_signer_claims(agreement_id,organization_id,expected_email,token_hash,expires_at,
    claimed_by,claimed_at,notification_job_id)
    values(p_agreement_id,p_organization_id,v_email,encode(sha256(convert_to(v_token,'UTF8')),'hex'),v_expiry,
      v_recipient,case when v_recipient is not null then v_now end,v_job);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,v_actor,'user','rental_agreement.issued','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('applicationId',p_application_id,'setupId',p_setup_id,'setupRevision',v_setup.revision,
        'sourceVersionId',v_version.id,'termsSha256',v_digest,'requiredCount',cardinality(v_required)+1,'currency',v_currency));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(p_organization_id,'rental_agreement.issued','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('agreementId',p_agreement_id,'unitId',v_unit.id,'applicationId',p_application_id));
  return jsonb_build_object('agreementId',p_agreement_id,'status','open','replayed',false);
end;
$$;

create or replace function public.get_rental_application_signing_setup(p_organization_id uuid,p_application_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_setup private.homeowner_lease_setups%rowtype;
  v_app public.rental_applications%rowtype;
begin
  perform private.enter_organization_context(p_organization_id);
  v_setup := private.require_application_signing_setup(p_organization_id,p_application_id);
  select * into strict v_app from public.rental_applications a where a.id=p_application_id;
  return jsonb_build_object('applicationId',v_app.id,'applicationVersion',v_app.version,
    'setupId',v_setup.id,'setupRevision',v_setup.revision,'unitId',v_app.unit_id,'name',concat_ws(' ',v_app.first_name,v_app.last_name),
    'terms',jsonb_build_object('startDate',v_setup.draft->>'startDate','endDate',v_setup.draft->>'endDate',
      'rentAmount',v_setup.draft->>'rentAmount','rentFrequency',v_setup.draft->>'rentFrequency',
      'firstChargeDueDate',v_setup.draft->>'firstChargeDueDate','openingBalance',v_setup.draft->>'openingBalance',
      'currency',(select b.functional_currency_code from public.properties p join public.accounting_books b
        on b.id=p.accounting_book_id and b.organization_id=p.organization_id where p.id=v_app.property_id)),
    'email',v_app.email::text,'requiredRenterEmails',(
      select coalesce(jsonb_agg(lower(trim(m->>'email')) order by lower(trim(m->>'email'))),'[]'::jsonb)
      from jsonb_array_elements(v_setup.draft->'members') m where m->'financiallyResponsible'='true'::jsonb
    ),'agreementId',(
      select a.id from private.rental_agreement_application_links l
      join private.rental_agreements a on a.id=l.agreement_id
      where l.setup_id=v_setup.id and (a.status='executed' or (a.status='open' and a.expires_at>now()))
      order by a.issued_at desc limit 1
    ));
end;
$$;

create function private.rental_co_lessee_notice_allowed(p_org uuid,p_template text,p_payload jsonb,p_recipient uuid)
returns boolean language sql stable set search_path='' as $$
  select p_template<>'rental_agreement_co_lessee_requested' or exists (
    select 1 from private.rental_agreements a
    join private.rental_agreement_signers s on s.agreement_id=a.id and s.capacity='lessee' and s.user_id=p_recipient
    join auth.users u on u.id=s.user_id and u.email_confirmed_at is not null and lower(trim(u.email))=s.email_at_issue
    left join public.profiles p on p.user_id=s.user_id
    join public.organization_memberships m on m.organization_id=a.organization_id and m.user_id=a.created_by
      and m.status='active' and m.role_code='org_owner' and m.starts_at<=statement_timestamp()
      and (m.ends_at is null or m.ends_at>statement_timestamp())
    where a.organization_id=p_org and a.id::text=p_payload->>'agreementId'
      and a.status='open' and a.expires_at>statement_timestamp() and coalesce(p.status,'active')='active'
      and not exists(select 1 from private.rental_agreement_signatures sig where sig.agreement_id=a.id and sig.user_id=s.user_id)
  );
$$;
revoke all on function private.rental_co_lessee_notice_allowed(uuid,text,jsonb,uuid) from public,anon,authenticated,service_role;

create or replace function private.claim_notification_job_batch(
  p_channel text,
  p_limit integer,
  p_worker_run_id text,
  p_exact_job uuid,
  p_include_rental_lifecycle boolean
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_suppressed integer := 0;
  v_jobs jsonb;
  -- The legacy worker dead-letters codes it cannot render. Leave these queued during a
  -- rolling deployment or rollback so a worker with the corresponding templates can claim them.
  v_rental_release_templates constant text[] := array[
    'message_rental_tour_received','message_rental_application_received','message_rental_application_updated',
    'message_rental_application_withdrawn','rental_application_received','rental_application_changes_requested',
    'rental_application_lease_preparing','rental_application_closed','rental_application_withdrawn',
    'rental_agreement_signing_requested','rental_agreement_co_lessee_requested','rental_agreement_signature_required','rental_agreement_renter_signed',
    'rental_agreement_renter_executed','rental_agreement_operator_executed','rental_agreement_renter_closed',
    'rental_agreement_operator_closed','rental_tour_cancelled','rental_tour_rescheduled',
    'rental_inquiry_reply','rental_tour_reply','rental_conversation_access',
    'message_rental_inquiry_reply','message_rental_tour_reply'
  ];
begin
  if p_channel is null or p_channel not in ('in_app','email','sms','whatsapp','push') then
    raise exception using errcode='23514',message='INVALID_NOTIFICATION_CHANNEL';
  end if;
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception using errcode='23514',message='INVALID_NOTIFICATION_BATCH_SIZE';
  end if;
  if p_worker_run_id is null or length(trim(p_worker_run_id)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_WORKER_RUN_ID';
  end if;

  -- A queued prospect notification may outlive a professional owner's scope.
  -- Keep the original recipient stable for provider replay and cancel stale mail.
  with revoked as (
    select j.id from private.notification_jobs j
    where j.channel=p_channel and j.status='queued' and j.available_at<=now()
      and (p_exact_job is null or j.id=p_exact_job)
      and (not private.professional_rental_notice_recipient_allowed(j.organization_id,j.template_code,j.payload,j.recipient_user_id)
        or not private.rental_co_lessee_notice_allowed(j.organization_id,j.template_code,j.payload,j.recipient_user_id))
    for update skip locked
  )
  update private.notification_jobs j set status='canceled',last_error='RECIPIENT_SCOPE_ENDED'
  from revoked where j.id=revoked.id;

  -- Preference suppression. in_app is not a preference-gated channel (the preference table's own check
  -- constraint excludes it), and a null category is transactional mail that must always send.
  if p_channel <> 'in_app' then
    with suppressible as (
      select j.id
      from private.notification_jobs j
      where j.channel = p_channel
        and (p_exact_job is null or j.id=p_exact_job)
        and (p_include_rental_lifecycle or j.template_code <> all(v_rental_release_templates))
        and j.status = 'queued'
        and j.available_at <= now()
        and j.recipient_user_id is not null
        and private.notification_template_category(j.template_code) is not null
        and exists (
          select 1 from public.notification_preferences np
          where np.user_id = j.recipient_user_id
            and np.channel = j.channel
            and np.category = private.notification_template_category(j.template_code)
            and np.enabled = false
        )
      for update skip locked
    )
    update private.notification_jobs j
    set status = 'canceled', last_error = 'RECIPIENT_OPTED_OUT'
    from suppressible s
    where j.id = s.id;
    get diagnostics v_suppressed = row_count;
  end if;

  with due as (
    select j.id
    from private.notification_jobs j
    where j.channel = p_channel
      and (p_exact_job is null or j.id=p_exact_job)
      and (p_include_rental_lifecycle or j.template_code <> all(v_rental_release_templates))
      and j.status = 'queued'
      and j.available_at <= now()
    and private.professional_rental_notice_recipient_allowed(j.organization_id,j.template_code,j.payload,j.recipient_user_id)
      and private.rental_co_lessee_notice_allowed(j.organization_id,j.template_code,j.payload,j.recipient_user_id)
    order by j.available_at, j.created_at
    limit p_limit
    for update skip locked
  ),
  claimed as (
    update private.notification_jobs j
    set status = 'processing',
        attempts = j.attempts + 1,
        claimed_at = now(),
        worker_run_id = p_worker_run_id
    from due d
    where j.id = d.id
    returning j.id, j.organization_id, j.template_code, j.locale, j.channel,
              j.recipient_user_id, j.recipient_address, j.payload, j.attempts, j.max_attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'notificationJobId', c.id,
    'organizationId', c.organization_id,
    'templateCode', c.template_code,
    'category', private.notification_template_category(c.template_code),
    'locale', c.locale,
    'channel', c.channel,
    'recipientUserId', c.recipient_user_id,
    'recipientAddress', coalesce(c.recipient_address, u.email),
    'payload', c.payload,
    'attempt', c.attempts,
    'maxAttempts', c.max_attempts
  ) order by c.id), '[]'::jsonb)
  into v_jobs
  from claimed c
  left join auth.users u on u.id = c.recipient_user_id;

  return jsonb_build_object(
    'workerRunId', p_worker_run_id,
    'channel', p_channel,
    'claimed', jsonb_array_length(v_jobs),
    'suppressed', v_suppressed,
    'jobs', v_jobs
  );
end;
$$;

commit;
