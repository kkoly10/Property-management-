begin;

-- Existing invites are the primary application slot. Keep their token,
-- address, delivery job and resend receipts intact.
alter table private.rental_agreement_signer_claims
  add column id uuid not null default gen_random_uuid(),
  add column is_primary boolean not null default true,
  drop constraint rental_agreement_signer_claims_pkey,
  add primary key (id),
  add unique (agreement_id, expected_email);
create unique index rental_agreement_claim_primary_per_agreement
  on private.rental_agreement_signer_claims (agreement_id) where is_primary;
create unique index rental_agreement_claim_account_per_agreement
  on private.rental_agreement_signer_claims (agreement_id, claimed_by) where claimed_by is not null;

-- Issue, claim and recover against the exact financially responsible roster
-- approved with the PDF. The primary email remains bound to the application.
create function private.application_agreement_has_approved_renter(
  p_link private.rental_agreement_application_links,p_email text
) returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from private.homeowner_lease_setups s
    cross join lateral jsonb_array_elements(s.draft->'members') m
    where s.id=p_link.setup_id and s.organization_id=p_link.organization_id and s.status='draft'
      and s.source_rental_application_id=p_link.application_id
      and private.application_agreement_terms_digest(s.draft)=p_link.approved_terms_sha256
      and m->'financiallyResponsible'='true'::jsonb and lower(trim(m->>'email'))=p_email
  )
$$;
revoke all on function private.application_agreement_has_approved_renter(private.rental_agreement_application_links,text)
  from public,anon,authenticated,service_role;

create function private.is_current_agreement_issuing_owner(a private.rental_agreements,p_actor uuid)
returns boolean language sql stable set search_path='' as $$
  select a.created_by=p_actor and exists (
    select 1 from public.organization_memberships m
    where m.organization_id=a.organization_id and m.user_id=p_actor and m.role_code='org_owner'
      and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
  )
$$;
revoke all on function private.is_current_agreement_issuing_owner(private.rental_agreements,uuid)
  from public,anon,authenticated,service_role;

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
  v_pending_email text;
  v_claim_id uuid;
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
  if exists(select 1 from auth.users u where u.id=v_actor and lower(trim(u.email))=any(v_required)) then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_PARTIES';
  end if;
  if exists (
    select lower(trim(u.email)) from auth.users u left join public.profiles p on p.user_id=u.id
    where lower(trim(u.email))=any(v_required)
    group by lower(trim(u.email))
    having count(*)>1 or bool_or(coalesce(p.status,'active')<>'active')
  ) then
    raise exception using errcode='23514',message='APPLICATION_CO_SIGNERS_UNAVAILABLE';
  end if;

  select u.id into v_recipient from auth.users u where lower(trim(u.email))=v_email
    and u.email_confirmed_at is not null for share;
  select coalesce(array_agg(candidate.id order by candidate.id),'{}'::uuid[]) into v_co_lessees
  from (
    select u.id from auth.users u
    where lower(trim(u.email))=any(v_required) and lower(trim(u.email))<>v_email
      and u.email_confirmed_at is not null
    order by u.id for share
  ) candidate;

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
  -- Each first-time co-lessee receives a separate capability and OTP flow.
  for v_pending_email in
    select e.address from unnest(v_required) e(address)
    where e.address<>v_email and not exists (
      select 1 from private.rental_agreement_signers s where s.agreement_id=p_agreement_id
        and s.capacity='lessee' and s.email_at_issue=e.address
    )
  loop
    v_claim_id:=gen_random_uuid();
    v_token:=encode(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),'hex');
    insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_address,payload,idempotency_key)
      values(p_organization_id,'rental_agreement_signing_requested',v_locale,'email',v_pending_email,
        jsonb_build_object('agreementId',p_agreement_id,'expiresAt',v_expiry,'signingInvitationToken',v_token),
        'rental-agreement-invite:'||p_agreement_id::text||':'||v_claim_id::text)
      returning id into v_job;
    insert into private.rental_agreement_signer_claims(id,agreement_id,organization_id,expected_email,token_hash,expires_at,
      is_primary,notification_job_id)
      values(v_claim_id,p_agreement_id,p_organization_id,v_pending_email,encode(sha256(convert_to(v_token,'UTF8')),'hex'),
        v_expiry,false,v_job);
  end loop;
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

create or replace function public.begin_rental_application_signer_access(p_token_hash text,p_request_email boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_claim private.rental_agreement_signer_claims%rowtype;
begin
  if coalesce(p_token_hash,'') !~ '^[a-f0-9]{64}$' or p_request_email is null then return null; end if;
  select c.* into v_claim from private.rental_agreement_signer_claims c
    join private.rental_agreement_application_links l on l.agreement_id=c.agreement_id and l.organization_id=c.organization_id
    join private.rental_agreements a on a.id=c.agreement_id and a.organization_id=c.organization_id
    join public.rental_applications app on app.id=l.application_id and app.organization_id=l.organization_id
  where c.token_hash=p_token_hash and c.expires_at>clock_timestamp()
    and a.status in ('open','executed') and app.status in ('lease_preparation','converted')
    and app.verified_at is not null
    and (not c.is_primary or lower(trim(app.email::text))=c.expected_email)
    and ((a.status='executed' and c.claimed_by is not null)
      or private.application_agreement_has_approved_renter(l,c.expected_email))
    for update of c;
  if not found then return null; end if;
  if p_request_email then
    if v_claim.last_auth_requested_at>clock_timestamp()-interval '1 minute' then
      return jsonb_build_object('throttled',true);
    end if;
    update private.rental_agreement_signer_claims set last_auth_requested_at=clock_timestamp()
      where id=v_claim.id;
  end if;
  return jsonb_build_object('agreementId',v_claim.agreement_id,'expectedEmail',v_claim.expected_email,'throttled',false);
end;
$$;

create or replace function public.claim_rental_application_agreement(p_agreement_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_link private.rental_agreement_application_links%rowtype;
  v_agreement private.rental_agreements%rowtype;
  v_app public.rental_applications%rowtype;
  v_claim private.rental_agreement_signer_claims%rowtype;
  v_email text;
  v_participant uuid;
begin
  select * into v_link from private.rental_agreement_application_links l where l.agreement_id=p_agreement_id;
  if not found then raise exception using errcode='42501',message='AGREEMENT_CLAIM_UNAVAILABLE'; end if;
  select * into strict v_agreement from private.rental_agreements a where a.id=p_agreement_id;
  perform 1 from public.units u where u.id=v_agreement.unit_id and u.organization_id=v_link.organization_id for update;
  select * into strict v_app from public.rental_applications app where app.id=v_link.application_id
    and app.organization_id=v_link.organization_id for update;
  select * into strict v_agreement from private.rental_agreements a where a.id=p_agreement_id for update;
  select lower(trim(u.email)) into v_email from auth.users u left join public.profiles p on p.user_id=u.id
    where u.id=v_actor and u.email_confirmed_at is not null and coalesce(p.status,'active')='active' for share of u;
  if not found then raise exception using errcode='42501',message='AGREEMENT_CLAIM_UNAVAILABLE'; end if;
  select * into v_claim from private.rental_agreement_signer_claims c
    where c.agreement_id=p_agreement_id and c.organization_id=v_link.organization_id and c.expected_email=v_email for update;
  if not found or v_actor=v_agreement.created_by or v_app.verified_at is null
    or (v_claim.is_primary and lower(trim(v_app.email::text)) is distinct from v_email)
    or (select count(*) from auth.users u where lower(trim(u.email))=v_email)<>1 then
    raise exception using errcode='42501',message='AGREEMENT_CLAIM_UNAVAILABLE';
  end if;
  if v_claim.claimed_by=v_actor and v_agreement.status in ('open','executed')
    and (v_agreement.status='executed' or v_agreement.expires_at>clock_timestamp()) then
    return jsonb_build_object('agreementId',p_agreement_id,'claimed',true,'replayed',true);
  end if;
  if v_claim.claimed_by is not null or v_app.status<>'lease_preparation'
    or v_agreement.status<>'open' or v_claim.expires_at<=clock_timestamp()
    or not private.application_agreement_has_approved_renter(v_link,v_email)
    or exists(select 1 from private.rental_agreement_signers s where s.agreement_id=p_agreement_id and s.user_id=v_actor) then
    raise exception using errcode='42501',message='AGREEMENT_CLAIM_UNAVAILABLE';
  end if;
  perform private.assert_rental_application_evidence_ready(v_link.organization_id,v_app.id);
  insert into private.rental_agreement_signers(agreement_id,user_id,capacity)
    values(p_agreement_id,v_actor,'lessee') returning participant_id into v_participant;
  update private.rental_agreement_signer_claims set claimed_by=v_actor,claimed_at=clock_timestamp()
    where id=v_claim.id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(v_link.organization_id,v_actor,'user','rental_agreement.signer_access_claimed','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('participantId',v_participant,'applicationId',v_app.id,'signerSlotId',v_claim.id));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(v_link.organization_id,'rental_agreement.signer_access_claimed','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('agreementId',p_agreement_id,'participantId',v_participant));
  return jsonb_build_object('agreementId',p_agreement_id,'claimed',true,'replayed',false);
end;
$$;

create or replace function private.rental_agreement_summary(a private.rental_agreements)
returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'agreementId',a.id,'sourceVersionId',a.source_version_id,'sourceSha256',a.source_sha256,
    'title',a.title,'propertyLabel',a.property_label,'unitLabel',a.unit_label,'issuedAt',a.issued_at,'expiresAt',a.expires_at,
    'status',case when a.status='open' and a.expires_at<=statement_timestamp() then 'expired' else a.status end,
    'requiredCount',count(s.user_id)+(
      select count(*) from private.rental_agreement_signer_claims c where c.agreement_id=a.id and c.claimed_by is null
    ),'signedCount',count(sig.user_id),
    'applicationLinked',exists(select 1 from private.rental_agreement_application_links l where l.agreement_id=a.id),
    'tenancyStatus',(select t.status from private.rental_agreement_filings f join public.tenancies t
      on t.id=f.tenancy_id and t.organization_id=f.organization_id where f.agreement_id=a.id),
    'myCapacity',max(s.capacity) filter (where s.user_id=auth.uid()),
    'iSigned',count(sig.user_id) filter (where sig.user_id=auth.uid())>0
  )
  from private.rental_agreement_signers s
  left join private.rental_agreement_signatures sig on sig.agreement_id=s.agreement_id and sig.user_id=s.user_id
  where s.agreement_id=a.id
$$;

create or replace function public.locate_rental_fast_mail(
  p_kind text,p_target_id uuid,p_email text default null,p_operation_key text default null
)
returns uuid language plpgsql stable security definer set search_path=''
as $$
declare
  v_job uuid;
  v_route text;
  v_scope text;
  v_key text;
begin
  if p_kind='agreement' then
    select c.notification_job_id into v_job from private.rental_agreement_signer_claims c
    join private.rental_agreements a on a.id=c.agreement_id and a.organization_id=c.organization_id
    where c.agreement_id=p_target_id and c.is_primary and a.status='open' and a.expires_at>now() and c.expires_at>now();
    return v_job;
  end if;
  case p_kind
    when 'inquiry' then v_route:='SubmitPublicRentalInquiry';
    when 'tour' then v_route:='SubmitPublicRentalTour';
    when 'application' then v_route:='SubmitPublicRentalApplication';
    else return null;
  end case;
  if p_target_id is null or p_email is null or length(p_email)>320
    or p_operation_key is null or length(p_operation_key) not between 8 and 200 then return null; end if;
  v_scope:='public-'||p_kind||':'||p_target_id::text||':'||
    substr(encode(sha256(convert_to(lower(btrim(p_email)),'UTF8')),'hex'),1,32);
  v_key:=encode(sha256(convert_to(v_scope||'|'||btrim(p_operation_key),'UTF8')),'hex');
  select j.id into v_job
  from public.rental_listings l
  join private.idempotency_records r on r.organization_id=l.organization_id and r.actor_scope=v_scope
    and r.route=v_route and r.idempotency_key=v_key and r.state='completed'
  join private.notification_jobs j on j.organization_id=r.organization_id
    and j.idempotency_key='rental-'||p_kind||'-verification:'||r.resource_id::text
    and j.template_code='rental_'||p_kind||'_verification' and j.channel='email'
  where l.public_id=p_target_id and j.status='queued' and j.available_at<=now()
    and j.payload ? 'verificationToken';
  return v_job;
end;
$$;

create function private.resend_application_signer_invitation(
  p_organization_id uuid,p_agreement_id uuid,p_operation_id uuid,p_slot_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_agreement private.rental_agreements%rowtype;
  v_link private.rental_agreement_application_links%rowtype;
  v_app public.rental_applications%rowtype;
  v_claim private.rental_agreement_signer_claims%rowtype;
  v_setup private.homeowner_lease_setups%rowtype;
  v_previous private.notification_jobs%rowtype;
  v_prefix text;
  v_key text;
  v_token text;
  v_job uuid;
  v_receipt_scope jsonb;
begin
  if p_organization_id is null or p_agreement_id is null or p_operation_id is null then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_INVITATION_RESEND';
  end if;
  v_agreement:=private.agreement_visible_to_actor(p_agreement_id,p_organization_id);
  if private.is_current_agreement_issuing_owner(v_agreement,v_actor) is distinct from true then
    raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN';
  end if;
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then
    raise exception using errcode='42501',message='MFA_REQUIRED';
  end if;
  select * into v_link from private.rental_agreement_application_links l
  where l.agreement_id=v_agreement.id and l.organization_id=p_organization_id;
  if not found then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;

  -- Match signing and claim lock order so a concurrent signature, withdrawal or close cannot
  -- rotate a terminal request or change which application has been approved.
  perform 1 from public.units u where u.id=v_agreement.unit_id and u.organization_id=p_organization_id for update;
  select * into strict v_app from public.rental_applications a
  where a.id=v_link.application_id and a.organization_id=p_organization_id for update;
  select * into strict v_agreement from private.rental_agreements a where a.id=p_agreement_id for update;
  perform 1 from public.organization_memberships m
    where m.organization_id=p_organization_id and m.user_id=v_actor and m.role_code='org_owner'
      and m.status='active' and m.starts_at<=clock_timestamp() and (m.ends_at is null or m.ends_at>clock_timestamp())
    for share;
  if not found then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;
  select * into v_claim from private.rental_agreement_signer_claims c
  where c.agreement_id=v_agreement.id and c.organization_id=p_organization_id
    and ((p_slot_id is null and c.is_primary) or (c.id=p_slot_id and not c.is_primary)) for update;
  if not found then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;

  v_prefix:=case when v_claim.is_primary then 'rental-agreement-resend:'||p_agreement_id::text||':'
    else 'rental-agreement-slot-resend:'||v_claim.id::text||':' end;
  v_receipt_scope:=case when v_claim.is_primary then '{}'::jsonb else jsonb_build_object('slotId',v_claim.id) end;
  v_key:=v_prefix||p_operation_id::text;
  select j.id into v_job from private.notification_jobs j where j.organization_id=p_organization_id
    and j.channel='email' and j.template_code='rental_agreement_signing_requested' and j.idempotency_key=v_key;
  if found then
    return jsonb_build_object('agreementId',p_agreement_id,'notificationJobId',v_job,'replayed',true)||v_receipt_scope;
  end if;

  if v_agreement.status<>'open' or v_agreement.expires_at<=clock_timestamp()
    or v_claim.expires_at<=clock_timestamp() or v_app.status<>'lease_preparation' or v_app.verified_at is null
    or (v_claim.is_primary and lower(trim(v_app.email::text)) is distinct from v_claim.expected_email)
    or not private.application_agreement_has_approved_renter(v_link,v_claim.expected_email)
    or exists (
      select 1 from auth.users u left join public.profiles p on p.user_id=u.id
      where lower(trim(u.email))=v_claim.expected_email
        and coalesce(p.status,'active')<>'active'
    )
    or (select count(*) from auth.users u where lower(trim(u.email))=v_claim.expected_email)>1
    or (v_claim.claimed_by is not null and not exists (
      select 1 from auth.users u where u.id=v_claim.claimed_by and lower(trim(u.email))=v_claim.expected_email
        and u.email_confirmed_at is not null
    ))
    or exists(select 1 from private.rental_agreement_signatures s
      where s.agreement_id=v_agreement.id and s.user_id=v_claim.claimed_by) then
    raise exception using errcode='23514',message='AGREEMENT_INVITATION_NOT_OPEN';
  end if;
  v_setup:=private.require_application_signing_setup(p_organization_id,v_app.id);
  if v_setup.id is distinct from v_link.setup_id
    or private.application_agreement_terms_digest(v_setup.draft) is distinct from v_link.approved_terms_sha256 then
    raise exception using errcode='23514',message='APPLICATION_AGREEMENT_TERMS_LOCKED';
  end if;
  perform private.assert_rental_application_evidence_ready(p_organization_id,v_app.id);

  select * into v_previous from private.notification_jobs j where j.id=v_claim.notification_job_id
    and j.organization_id=p_organization_id and j.channel='email' and j.template_code='rental_agreement_signing_requested'
    and j.payload->>'agreementId'=p_agreement_id::text and j.recipient_address=v_claim.expected_email for update;
  if not found then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;
  if v_previous.status='processing' then
    raise exception using errcode='23514',message='AGREEMENT_INVITATION_IN_FLIGHT';
  end if;
  if v_previous.created_at>clock_timestamp()-interval '5 minutes' then
    raise exception using errcode='23514',message='AGREEMENT_INVITATION_RESEND_COOLDOWN';
  end if;
  if (select count(*) from private.notification_jobs j
    where j.organization_id=p_organization_id and j.channel='email' and j.idempotency_key like v_prefix||'%')>=3 then
    raise exception using errcode='23514',message='AGREEMENT_INVITATION_RESEND_LIMIT';
  end if;

  v_token:=encode(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),'hex');
  insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_address,payload,idempotency_key)
    values(p_organization_id,'rental_agreement_signing_requested',v_previous.locale,'email',v_claim.expected_email,
      jsonb_build_object('agreementId',p_agreement_id,'expiresAt',v_claim.expires_at,'signingInvitationToken',v_token)
        ||case when v_claim.is_primary then jsonb_build_object('applicationReference',v_app.public_reference) else '{}'::jsonb end,
      v_key)
    returning id into v_job;
  update private.notification_jobs set
    status=case when status in ('queued','failed') then 'canceled' else status end,
    payload=payload-'signingInvitationToken' where id=v_previous.id;
  update private.rental_agreement_signer_claims set
    token_hash=encode(sha256(convert_to(v_token,'UTF8')),'hex'),notification_job_id=v_job,last_auth_requested_at=null
    where id=v_claim.id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,v_actor,'user','rental_agreement.invitation_resent','rental_agreement',p_agreement_id,p_operation_id,
      jsonb_build_object('notificationJobId',v_job,'signerSlotId',v_claim.id));
  return jsonb_build_object('agreementId',p_agreement_id,'notificationJobId',v_job,'replayed',false)||v_receipt_scope;
end;
$$;

revoke all on function private.resend_application_signer_invitation(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

create or replace function public.resend_rental_agreement_invitation(
  p_organization_id uuid,p_agreement_id uuid,p_operation_id uuid
) returns jsonb language sql security definer set search_path='' as $$
  select private.resend_application_signer_invitation(p_organization_id,p_agreement_id,p_operation_id,null)
$$;

create function public.resend_rental_agreement_signer_invitation(
  p_organization_id uuid,p_agreement_id uuid,p_operation_id uuid,p_slot_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if p_slot_id is null then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_INVITATION_RESEND';
  end if;
  return private.resend_application_signer_invitation(p_organization_id,p_agreement_id,p_operation_id,p_slot_id);
end;
$$;
revoke all on function public.resend_rental_agreement_signer_invitation(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.resend_rental_agreement_signer_invitation(uuid,uuid,uuid,uuid) to authenticated;

create or replace function public.get_rental_agreement_invitation_delivery(p_organization_id uuid,p_agreement_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_agreement private.rental_agreements%rowtype;
  v_link private.rental_agreement_application_links%rowtype;
  v_setup private.homeowner_lease_setups%rowtype;
  v_state text;
  v_unsigned_renter boolean;
  v_reissue jsonb;
  v_additional jsonb;
  v_is_owner boolean;
begin
  if p_organization_id is null then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;
  v_agreement:=private.agreement_visible_to_actor(p_agreement_id,p_organization_id);
  select * into v_link from private.rental_agreement_application_links l
    where l.agreement_id=v_agreement.id and l.organization_id=v_agreement.organization_id;
  if not found then return null; end if;

  select case
    when d.status='delivered' then 'delivered'
    when d.status in ('bounced','complained','suppressed') then 'failed'
    when d.status='delayed' then 'delayed'
    when j.status='dead_letter' then 'failed'
    when d.status='accepted' or j.status='sent' then 'accepted'
    when j.status='failed' or (d.status='failed' and j.status in ('queued','processing')) then 'delayed'
    when j.status in ('queued','processing') then 'queued'
  end, not exists(select 1 from private.rental_agreement_signatures s
    where s.agreement_id=c.agreement_id and s.user_id=c.claimed_by) into v_state,v_unsigned_renter
  from private.rental_agreement_signer_claims c
  join private.notification_jobs j on j.id=c.notification_job_id and j.organization_id=c.organization_id
    and j.template_code='rental_agreement_signing_requested' and j.channel='email'
    and j.payload->>'agreementId'=c.agreement_id::text
  left join lateral private.get_notification_delivery_state(j.id) d on true
  where c.agreement_id=v_agreement.id and c.organization_id=v_agreement.organization_id and c.is_primary;

  v_is_owner:=private.is_current_agreement_issuing_owner(v_agreement,auth.uid());
  if v_is_owner then
    select jsonb_agg(jsonb_build_object(
      'slotId',c.id,'email',c.expected_email,'state',case
        when d.status='delivered' then 'delivered'
        when d.status in ('bounced','complained','suppressed') then 'failed'
        when d.status='delayed' then 'delayed'
        when j.status='dead_letter' then 'failed'
        when d.status='accepted' or j.status='sent' then 'accepted'
        when j.status='failed' or (d.status='failed' and j.status in ('queued','processing')) then 'delayed'
        when j.status in ('queued','processing') then 'queued' end,
      'resendEligible',v_agreement.status='open' and c.expires_at>statement_timestamp()
        and not exists (select 1 from private.rental_agreement_signatures s
          where s.agreement_id=c.agreement_id and s.user_id=c.claimed_by)
    ) order by c.expected_email) into v_additional
    from private.rental_agreement_signer_claims c
    join private.notification_jobs j on j.id=c.notification_job_id and j.organization_id=c.organization_id
      and j.template_code='rental_agreement_signing_requested' and j.channel='email'
      and j.payload->>'agreementId'=c.agreement_id::text and j.recipient_address=c.expected_email
    left join lateral private.get_notification_delivery_state(j.id) d on true
    where c.agreement_id=v_agreement.id and c.organization_id=v_agreement.organization_id and not c.is_primary;
  end if;

  if v_agreement.status='open' and v_agreement.expires_at<=statement_timestamp() then
    begin
      v_setup:=private.require_application_signing_setup(p_organization_id,v_link.application_id);
      if v_setup.id=v_link.setup_id and v_setup.unit_id=v_agreement.unit_id then
        v_reissue:=jsonb_build_object('unitId',v_setup.unit_id,'applicationId',v_link.application_id);
      end if;
    exception when insufficient_privilege then
      null;
    end;
  end if;

  return jsonb_build_object('agreementId',v_agreement.id,'state',v_state,'reissue',v_reissue,
    'resendEligible',coalesce(v_unsigned_renter,false) and v_is_owner
      and v_agreement.status='open' and v_agreement.expires_at>statement_timestamp())
    || case when v_additional is null then '{}'::jsonb else jsonb_build_object('additional',v_additional) end;
end;
$$;

create or replace function private.queue_rental_lifecycle_notifications()
returns trigger language plpgsql set search_path = ''
as $$
declare
  v_tour public.rental_tour_requests%rowtype;
  v_application public.rental_applications%rowtype;
  v_agreement private.rental_agreements%rowtype;
  v_owner_template text;
  v_renter_template text;
  v_renter_locale text;
  v_payload jsonb;
  v_signed_by uuid;
  v_signed_capacity text;
  v_reviewer uuid;
begin
  if new.aggregate_type='rental_tour' then
    select * into v_tour from public.rental_tour_requests t
    where t.id=new.aggregate_id and t.organization_id=new.organization_id;
    if not found then return new; end if;
    v_payload := jsonb_build_object('unitId',v_tour.unit_id,'tourReference',v_tour.public_reference);
    if new.event_type='rental_tour.verified' then
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
      select v_tour.organization_id,'message_rental_tour_received',o.locale,'email',o.user_id,v_payload,
        'rental-tour-verified:'||v_tour.id::text||':'||o.user_id::text
      from private.rental_notification_operator(v_tour.organization_id,v_tour.property_id,v_tour.listing_id) o
      on conflict(channel,idempotency_key) do nothing;
    elsif new.event_type in ('rental_tour.cancelled','rental_tour.rescheduled') then
      select j.locale into v_renter_locale from private.rental_tour_verifications v
      join private.notification_jobs j on j.id=v.notification_job_id and j.organization_id=v.organization_id
      where v.tour_request_id=v_tour.id and v.organization_id=v_tour.organization_id;
      update private.notification_jobs j set status='canceled',last_error='TOUR_UPDATED'
      where j.organization_id=v_tour.organization_id and j.status='queued'
        and j.template_code in ('rental_tour_confirmed','rental_tour_rescheduled','message_rental_tour_received')
        and j.payload->>'tourReference'=v_tour.public_reference;
      select v_payload||jsonb_build_object('publicId',l.public_id) into v_payload
      from public.rental_listings l where l.organization_id=v_tour.organization_id and l.id=v_tour.listing_id;
      if new.event_type='rental_tour.rescheduled' then
        v_payload := v_payload||jsonb_build_object(
          'confirmedStartAt',v_tour.confirmed_start_at,'timeZone',v_tour.property_time_zone,
          'meetingLocation',v_tour.confirmed_meeting_location
        );
      end if;
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_address,payload,idempotency_key)
      values(v_tour.organization_id,
        case when new.event_type='rental_tour.cancelled' then 'rental_tour_cancelled' else 'rental_tour_rescheduled' end,
        coalesce(v_renter_locale,'en-US'),'email',v_tour.email::text,v_payload,'rental-event:'||new.id::text)
      on conflict(channel,idempotency_key) do nothing;
    end if;
    return new;
  end if;

  if new.aggregate_type='rental_application' then
    select * into v_application from public.rental_applications a
    where a.id=new.aggregate_id and a.organization_id=new.organization_id;
    if not found or v_application.verified_at is null then return new; end if;
    v_payload:=jsonb_build_object('unitId',v_application.unit_id,'applicationReference',v_application.public_reference);
    case new.event_type
      when 'rental_application.verified' then
        if exists(select 1 from private.rental_application_evidence_packets p
          where p.organization_id=v_application.organization_id and p.application_id=v_application.id) then
          return new;
        end if;
        v_owner_template:='message_rental_application_received';
        v_renter_template:='rental_application_received';
      when 'rental_application.evidence_submitted' then
        if exists(select 1 from private.notification_jobs j where j.organization_id=v_application.organization_id
          and j.template_code='message_rental_application_received'
          and j.payload->>'applicationReference'=v_application.public_reference) then
          v_owner_template:='message_rental_application_updated';
        else
          v_owner_template:='message_rental_application_received';
        end if;
        select e.reviewer_user_id into v_reviewer from private.rental_application_evidence_packets e
        join private.rental_application_evidence_policies p on p.id=e.policy_id and p.enabled and p.approved_at<=now()
        where e.organization_id=v_application.organization_id and e.application_id=v_application.id;
        if not found then v_owner_template:=null; end if;
        v_renter_template:='rental_application_received';
      when 'rental_application.evidence_changes_requested' then
        v_renter_template:='rental_application_changes_requested';
      when 'rental_application.lease_prepared' then
        v_renter_template:='rental_application_lease_preparing';
      when 'rental_application.closed' then v_renter_template:='rental_application_closed';
      when 'rental_application.withdrawn' then
        v_renter_template:='rental_application_withdrawn';
        v_owner_template:='message_rental_application_withdrawn';
      else return new;
    end case;
    if new.event_type in ('rental_application.closed','rental_application.withdrawn') then
      update private.notification_jobs j set status='canceled',last_error='APPLICATION_ENDED'
      where j.organization_id=v_application.organization_id and j.status='queued'
        and j.template_code in ('message_rental_application_received','message_rental_application_updated',
          'rental_application_received','rental_application_changes_requested','rental_application_lease_preparing')
        and j.payload->>'applicationReference'=v_application.public_reference;
    end if;
    if v_owner_template is not null then
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
      select v_application.organization_id,v_owner_template,o.locale,'email',o.user_id,v_payload,
        'rental-event:'||new.id::text||':operator:'||o.user_id::text
      from private.rental_notification_operator(v_application.organization_id,v_application.property_id,v_application.listing_id,v_reviewer) o
      on conflict(channel,idempotency_key) do nothing;
    end if;
    if v_renter_template is not null then
      select j.locale into v_renter_locale from private.rental_application_verifications v
      join private.notification_jobs j on j.id=v.notification_job_id and j.organization_id=v.organization_id
      where v.application_id=v_application.id and v.organization_id=v_application.organization_id;
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_address,payload,idempotency_key)
      values(v_application.organization_id,v_renter_template,coalesce(v_renter_locale,'en-US'),'email',v_application.email::text,
        v_payload,'rental-event:'||new.id::text||':renter')
      on conflict(channel,idempotency_key) do nothing;
    end if;
    return new;
  end if;

  select * into v_agreement from private.rental_agreements a
  where a.id=new.aggregate_id and a.organization_id=new.organization_id;
  if not found then return new; end if;
  v_payload:=jsonb_build_object('agreementId',v_agreement.id);

  if new.event_type='rental_agreement.signed' and new.payload->>'status'='open' then
    select s.user_id,s.capacity into v_signed_by,v_signed_capacity
    from private.rental_agreement_signers s
    where s.agreement_id=v_agreement.id and s.participant_id::text=new.payload->>'participantId';
    if v_signed_capacity is distinct from 'lessee' then return new; end if;
    insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
    select v_agreement.organization_id,'rental_agreement_renter_signed',
      case when p.locale in ('en-US','en-CA','es-MX','fr-CA') then p.locale else 'en-US' end,'email',u.id,v_payload,
      'rental-agreement-signed:'||v_agreement.id::text||':'||u.id::text
    from auth.users u left join public.profiles p on p.user_id=u.id
    where u.id=v_signed_by and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
    on conflict(channel,idempotency_key) do nothing;

    if not exists(select 1 from private.rental_agreement_signers s
      where s.agreement_id=v_agreement.id and s.capacity='lessee' and not exists(
        select 1 from private.rental_agreement_signatures sig where sig.agreement_id=s.agreement_id and sig.user_id=s.user_id
      )) and not exists(select 1 from private.rental_agreement_signer_claims c
        where c.agreement_id=v_agreement.id and c.organization_id=v_agreement.organization_id and c.claimed_by is null) then
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
      select v_agreement.organization_id,'rental_agreement_signature_required',
        case when p.locale in ('en-US','en-CA','es-MX','fr-CA') then p.locale else 'en-US' end,'email',u.id,v_payload,
        'rental-agreement-countersign:'||v_agreement.id::text||':'||u.id::text
      from private.rental_agreement_signers s join auth.users u on u.id=s.user_id
      left join public.profiles p on p.user_id=u.id
      where s.agreement_id=v_agreement.id and s.capacity='landlord' and u.email_confirmed_at is not null
        and nullif(btrim(u.email),'') is not null and not exists(select 1 from private.rental_agreement_signatures sig
          where sig.agreement_id=s.agreement_id and sig.user_id=s.user_id)
      on conflict(channel,idempotency_key) do nothing;
    end if;
  elsif new.event_type in ('rental_agreement.executed','rental_agreement.declined','rental_agreement.void','rental_agreement.expired') then
    update private.notification_jobs j set status='canceled',last_error='AGREEMENT_ENDED'
    where j.organization_id=v_agreement.organization_id and j.status='queued'
      and j.template_code in ('rental_agreement_signature_required','rental_agreement_signing_requested')
      and j.payload->>'agreementId'=v_agreement.id::text;
    insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
    select v_agreement.organization_id,
      case when new.event_type='rental_agreement.executed' then
        case when s.capacity='landlord' then 'rental_agreement_operator_executed' else 'rental_agreement_renter_executed' end
      else
        case when s.capacity='landlord' then 'rental_agreement_operator_closed' else 'rental_agreement_renter_closed' end
      end,
      case when p.locale in ('en-US','en-CA','es-MX','fr-CA') then p.locale else 'en-US' end,'email',u.id,v_payload,
      'rental-event:'||new.id::text||':signer:'||s.user_id::text
    from private.rental_agreement_signers s join auth.users u on u.id=s.user_id
    left join public.profiles p on p.user_id=u.id
    where s.agreement_id=v_agreement.id and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
    on conflict(channel,idempotency_key) do nothing;
    if new.event_type<>'rental_agreement.executed' then
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_address,payload,idempotency_key)
      select v_agreement.organization_id,'rental_agreement_renter_closed','en-US','email',c.expected_email::text,'{}',
        'rental-event:'||new.id::text||':pending-applicant'
          ||case when c.is_primary then '' else ':'||c.id::text end
      from private.rental_agreement_signer_claims c
      where c.agreement_id=v_agreement.id and c.organization_id=v_agreement.organization_id and c.claimed_by is null
        and not exists(select 1 from private.rental_agreement_signers s join auth.users u on u.id=s.user_id
          where s.agreement_id=v_agreement.id and lower(u.email)=lower(c.expected_email::text))
      on conflict(channel,idempotency_key) do nothing;
    end if;
  end if;
  return new;
end;
$$;

commit;
