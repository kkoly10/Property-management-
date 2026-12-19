begin;

-- A standalone rental agreement (sent from Lease signing rather than from an approved application) could only
-- name renters who already had a verified Crecy account, so a landlord renting to someone new had to ask them to
-- sign up first and then send the lease again. Application-linked agreements already invite first-time renters:
-- a claim slot keeps the address and a hashed token, the email links to /documents/agreements/claim, the claim
-- route signs the renter in at that exact address, and the claim command turns the slot into a lessee signer.
-- Execution already waits for every unclaimed slot (sign_rental_agreement), and the lifecycle mail already writes
-- to unclaimed slots when an agreement ends. Standalone agreements now use the same slots:
--  - issue_rental_agreement still names an existing verified account as a signer, and opens a slot with its own
--    invitation email for an address with no verified account;
--  - begin_rental_application_signer_access and claim_rental_application_agreement accept a slot on an agreement
--    with no application link;
--  - the issuing owner sees each invitation's delivery and can resend it.
-- Standalone slots are never primary (primary is the application's own applicant).

-- Slots now name their agreement directly, in the same workspace, instead of an application link.
alter table private.rental_agreement_signer_claims
  add constraint rental_agreement_signer_claims_agreement_workspace_fk
    foreign key (organization_id,agreement_id)
    references private.rental_agreements(organization_id,id) on delete restrict not valid;
alter table private.rental_agreement_signer_claims
  validate constraint rental_agreement_signer_claims_agreement_workspace_fk;
alter table private.rental_agreement_signer_claims
  drop constraint rental_agreement_signer_claims_workspace_fk;

-- Claim a standalone slot for the signed-in renter at the invited address. Lock order matches the application
-- claim: the unit, then the agreement, then the slot.
create function private.claim_standalone_agreement_slot(p_agreement_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_agreement private.rental_agreements%rowtype;
  v_claim private.rental_agreement_signer_claims%rowtype;
  v_email text;
  v_participant uuid;
  v_slot_found boolean;
begin
  select * into v_agreement from private.rental_agreements a where a.id=p_agreement_id;
  if not found then raise exception using errcode='42501',message='AGREEMENT_CLAIM_UNAVAILABLE'; end if;
  perform 1 from public.units u where u.id=v_agreement.unit_id and u.organization_id=v_agreement.organization_id for update;
  select * into strict v_agreement from private.rental_agreements a where a.id=p_agreement_id for update;
  select lower(trim(u.email)) into v_email from auth.users u left join public.profiles p on p.user_id=u.id
    where u.id=v_actor and u.email_confirmed_at is not null and coalesce(p.status,'active')='active' for share of u;
  if not found then raise exception using errcode='42501',message='AGREEMENT_CLAIM_UNAVAILABLE'; end if;
  select * into v_claim from private.rental_agreement_signer_claims c
    where c.agreement_id=p_agreement_id and c.organization_id=v_agreement.organization_id
      and c.expected_email=v_email and not c.is_primary for update;
  v_slot_found:=found;
  if not v_slot_found or v_actor=v_agreement.created_by
    or (select count(*) from auth.users u where lower(trim(u.email))=v_email)<>1 then
    raise exception using errcode='42501',message='AGREEMENT_CLAIM_UNAVAILABLE';
  end if;
  if v_claim.claimed_by=v_actor and (v_agreement.status='executed'
    or (v_agreement.status='open' and v_agreement.expires_at>clock_timestamp())) then
    return jsonb_build_object('agreementId',p_agreement_id,'claimed',true,'replayed',true);
  end if;
  if v_claim.claimed_by is not null or v_agreement.status<>'open' or v_agreement.expires_at<=clock_timestamp()
    or v_claim.expires_at<=clock_timestamp()
    or exists(select 1 from private.rental_agreement_signers s where s.agreement_id=p_agreement_id and s.user_id=v_actor) then
    raise exception using errcode='42501',message='AGREEMENT_CLAIM_UNAVAILABLE';
  end if;
  insert into private.rental_agreement_signers(agreement_id,user_id,capacity)
    values(p_agreement_id,v_actor,'lessee') returning participant_id into v_participant;
  update private.rental_agreement_signer_claims set claimed_by=v_actor,claimed_at=clock_timestamp()
    where id=v_claim.id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(v_agreement.organization_id,v_actor,'user','rental_agreement.signer_access_claimed','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('participantId',v_participant,'signerSlotId',v_claim.id,'standalone',true));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(v_agreement.organization_id,'rental_agreement.signer_access_claimed','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('agreementId',p_agreement_id,'participantId',v_participant));
  return jsonb_build_object('agreementId',p_agreement_id,'claimed',true,'replayed',false);
end;
$$;
revoke all on function private.claim_standalone_agreement_slot(uuid) from public,anon,authenticated,service_role;

-- Resend a standalone slot's invitation: the application resend's rules without the application checks.
-- The caller (private.resend_application_signer_invitation) has already confirmed the issuing owner and MFA.
create function private.resend_standalone_signer_invitation(
  p_organization_id uuid,p_agreement_id uuid,p_operation_id uuid,p_slot_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_agreement private.rental_agreements%rowtype;
  v_claim private.rental_agreement_signer_claims%rowtype;
  v_previous private.notification_jobs%rowtype;
  v_prefix text;
  v_key text;
  v_token text;
  v_job uuid;
begin
  if p_slot_id is null then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;
  select * into strict v_agreement from private.rental_agreements a where a.id=p_agreement_id and a.organization_id=p_organization_id;
  perform 1 from public.units u where u.id=v_agreement.unit_id and u.organization_id=p_organization_id for update;
  select * into strict v_agreement from private.rental_agreements a where a.id=p_agreement_id for update;
  perform 1 from public.organization_memberships m
    where m.organization_id=p_organization_id and m.user_id=v_actor and m.role_code='org_owner'
      and m.status='active' and m.starts_at<=clock_timestamp() and (m.ends_at is null or m.ends_at>clock_timestamp())
    for share;
  if not found then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;
  select * into v_claim from private.rental_agreement_signer_claims c
  where c.agreement_id=v_agreement.id and c.organization_id=p_organization_id and c.id=p_slot_id and not c.is_primary for update;
  if not found then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;

  v_prefix:='rental-agreement-slot-resend:'||v_claim.id::text||':';
  v_key:=v_prefix||p_operation_id::text;
  select j.id into v_job from private.notification_jobs j where j.organization_id=p_organization_id
    and j.channel='email' and j.template_code='rental_agreement_signing_requested' and j.idempotency_key=v_key;
  if found then
    return jsonb_build_object('agreementId',p_agreement_id,'notificationJobId',v_job,'replayed',true,'slotId',v_claim.id);
  end if;

  if v_agreement.status<>'open' or v_agreement.expires_at<=clock_timestamp() or v_claim.expires_at<=clock_timestamp()
    or exists (
      select 1 from auth.users u left join public.profiles p on p.user_id=u.id
      where lower(trim(u.email))=v_claim.expected_email and coalesce(p.status,'active')<>'active'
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
      jsonb_build_object('agreementId',p_agreement_id,'expiresAt',v_claim.expires_at,'signingInvitationToken',v_token),v_key)
    returning id into v_job;
  update private.notification_jobs set
    status=case when status in ('queued','failed') then 'canceled' else status end,
    payload=payload-'signingInvitationToken' where id=v_previous.id;
  update private.rental_agreement_signer_claims set
    token_hash=encode(sha256(convert_to(v_token,'UTF8')),'hex'),notification_job_id=v_job,last_auth_requested_at=null
    where id=v_claim.id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,v_actor,'user','rental_agreement.invitation_resent','rental_agreement',p_agreement_id,p_operation_id,
      jsonb_build_object('notificationJobId',v_job,'signerSlotId',v_claim.id,'standalone',true));
  return jsonb_build_object('agreementId',p_agreement_id,'notificationJobId',v_job,'replayed',false,'slotId',v_claim.id);
end;
$$;
revoke all on function private.resend_standalone_signer_invitation(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.issue_rental_agreement(
  p_organization_id uuid,
  p_agreement_id uuid,
  p_unit_id uuid,
  p_document_version_id uuid,
  p_lessee_emails text[],
  p_valid_days integer,
  p_landlord_authority_confirmed boolean
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_unit public.units%rowtype;
  v_version public.document_versions%rowtype;
  v_document public.documents%rowtype;
  v_document_id uuid;
  v_emails text[];
  v_signers uuid[];
  v_previous private.rental_agreements%rowtype;
  v_hash text;
  v_now timestamptz := clock_timestamp();
  v_label text;
  v_invites text[];
  v_invite text;
  v_locale text;
  v_token text;
  v_job uuid;
  v_slot uuid;
  v_jobs uuid[]:='{}';
begin
  perform private.enter_organization_context(p_organization_id);
  if p_agreement_id is null or p_unit_id is null or p_document_version_id is null
    or p_valid_days is null or p_valid_days not between 1 and 30
    or p_landlord_authority_confirmed is distinct from true
    or p_lessee_emails is null or cardinality(p_lessee_emails) not between 1 and 8 then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_PARTIES';
  end if;
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then
    raise exception using errcode='42501',message='MFA_REQUIRED';
  end if;

  select array_agg(distinct lower(trim(email)) order by lower(trim(email))) into v_emails
  from unnest(p_lessee_emails) p(email)
  where email is not null and length(trim(email)) between 3 and 254 and position('@' in email)>1;
  if cardinality(p_lessee_emails) is distinct from cardinality(v_emails) then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_PARTIES';
  end if;

  select * into v_unit from public.units u
    where u.id=p_unit_id and u.organization_id=p_organization_id for share;
  if not found or not private.can_manage_rental_agreement(p_organization_id,v_unit.property_id)
    or not private.is_agreement_actor_verified(v_actor)
    or not exists (
      select 1 from public.organization_memberships m
      where m.organization_id=p_organization_id and m.user_id=v_actor and m.status='active'
        and m.role_code='org_owner' and m.starts_at<=v_now and (m.ends_at is null or m.ends_at>v_now)
    ) then
    raise exception using errcode='42501',message='AGREEMENT_ISSUE_FORBIDDEN';
  end if;

  v_hash := encode(sha256(convert_to(jsonb_build_object(
    'unitId',p_unit_id,'versionId',p_document_version_id,'lessees',v_emails,'validDays',p_valid_days
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended('rental-agreement-issue:'||p_agreement_id::text,0));
  select * into v_previous from private.rental_agreements a where a.id=p_agreement_id;
  if found then
    if v_previous.organization_id is distinct from p_organization_id or v_previous.created_by is distinct from v_actor
      or v_previous.issue_hash is distinct from v_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('agreementId',p_agreement_id,'status',v_previous.status,'replayed',true);
  end if;

  -- A fresh issue must use the same current clean PDF as the picker and
  -- filing. The version insert guard takes the parent and marker first.
  select v.document_id into v_document_id from public.document_versions v
    where v.id=p_document_version_id and v.organization_id=p_organization_id;
  select * into v_document from public.documents d
    where d.id=v_document_id and d.organization_id=p_organization_id
      and d.status='active' and d.document_type='rental_agreement_source'
      and d.tenancy_id is null and d.property_id=v_unit.property_id
      and (d.unit_id is null or d.unit_id=v_unit.id)
    for no key update;
  if not found or v_unit.operational_status<>'active' then
    raise exception using errcode='23514',message='AGREEMENT_SOURCE_UNAVAILABLE';
  end if;
  perform private.lock_authority_write('signed_document',v_document.id);
  select * into v_version from public.document_versions v
    where v.id=p_document_version_id and v.organization_id=p_organization_id
      and v.document_id=v_document.id for share;
  if not found or v_version.upload_status<>'clean' or v_version.storage_bucket<>'private-documents'
    or v_version.mime_type<>'application/pdf'
    or exists(select 1 from public.document_versions later
      where later.document_id=v_document.id and later.organization_id=p_organization_id
        and later.version_number>v_version.version_number) then
    raise exception using errcode='23514',message='AGREEMENT_SOURCE_UNAVAILABLE';
  end if;
  select p.name into strict v_label from public.properties p
    where p.id=v_unit.property_id and p.organization_id=p_organization_id;

  -- The landlord cannot also be a renter on their own agreement.
  if exists(select 1 from auth.users u where u.id=v_actor and lower(trim(u.email))=any(v_emails)) then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_PARTIES';
  end if;
  -- One verified account at an address signs as that renter. An address with no verified account, and at most one
  -- unconfirmed sign-up, is invited to claim its place. Anything else cannot be matched to one person.
  if exists(select 1 from unnest(v_emails) p(email) cross join lateral (
      select count(*) filter (where u.email_confirmed_at is not null) as verified,count(*) as accounts
      from auth.users u where lower(trim(u.email))=p.email) n
    where n.verified>1 or (n.verified=0 and n.accounts>1)) then
    raise exception using errcode='23514',message='AGREEMENT_SIGNERS_UNAVAILABLE';
  end if;
  select array_agg(candidate.id order by candidate.id) into v_signers
  from (
    select u.id from auth.users u
    where lower(trim(u.email))=any(v_emails) and u.email_confirmed_at is not null and u.id<>v_actor
    order by u.id for share
  ) candidate;
  select array_agg(p.email order by p.email) into v_invites
  from unnest(v_emails) p(email)
  where not exists(select 1 from auth.users u where lower(trim(u.email))=p.email and u.email_confirmed_at is not null);

  insert into private.rental_agreements(
    id,organization_id,property_id,unit_id,source_version_id,source_sha256,title,property_label,unit_label,
    created_by,issue_hash,issued_at,expires_at
  ) values (
    p_agreement_id,p_organization_id,v_unit.property_id,v_unit.id,v_version.id,lower(v_version.sha256_hex),
    v_document.title,v_label,v_unit.unit_code,v_actor,v_hash,v_now,v_now+make_interval(days=>p_valid_days)
  );
  insert into private.rental_agreement_signers(agreement_id,user_id,capacity)
    values (p_agreement_id,v_actor,'landlord');
  insert into private.rental_agreement_signers(agreement_id,user_id,capacity)
    select p_agreement_id,lessee,'lessee' from unnest(coalesce(v_signers,'{}'::uuid[])) s(lessee);
  -- Each first-time renter gets a slot and a private link; the email goes to the address the landlord typed.
  if v_invites is not null then
    select case when o.default_locale in ('en-US','en-CA','es-MX','fr-CA') then o.default_locale else 'en-US' end
      into strict v_locale from public.organizations o where o.id=p_organization_id;
    foreach v_invite in array v_invites loop
      v_slot:=gen_random_uuid();
      v_token:=encode(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),'hex');
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_address,payload,idempotency_key)
        values(p_organization_id,'rental_agreement_signing_requested',v_locale,'email',v_invite,
          jsonb_build_object('agreementId',p_agreement_id,'expiresAt',v_now+make_interval(days=>p_valid_days),
            'signingInvitationToken',v_token),'rental-agreement-standalone-invite:'||v_slot::text)
        returning id into v_job;
      v_jobs:=v_jobs||v_job;
      insert into private.rental_agreement_signer_claims(id,agreement_id,organization_id,expected_email,token_hash,expires_at,
        is_primary,notification_job_id)
        values(v_slot,p_agreement_id,p_organization_id,v_invite,encode(sha256(convert_to(v_token,'UTF8')),'hex'),
          v_now+make_interval(days=>p_valid_days),false,v_job);
    end loop;
  end if;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (p_organization_id,v_actor,'user','rental_agreement.issued','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('sourceVersionId',v_version.id,'unitId',v_unit.id,'requiredCount',coalesce(cardinality(v_signers),0)+coalesce(cardinality(v_invites),0)+1,
        'invitedCount',coalesce(cardinality(v_invites),0),'landlordAuthorityConfirmed',true));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'rental_agreement.issued','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('agreementId',p_agreement_id,'unitId',v_unit.id));
  return jsonb_build_object('agreementId',p_agreement_id,'status','open','replayed',false,
    'invitedCount',coalesce(cardinality(v_invites),0),'invitationJobIds',to_jsonb(v_jobs));
end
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
  if not found then
    -- A first-time renter named on a standalone agreement: no application link, never the primary slot.
    select c.* into v_claim from private.rental_agreement_signer_claims c
      join private.rental_agreements a on a.id=c.agreement_id and a.organization_id=c.organization_id
    where c.token_hash=p_token_hash and c.expires_at>clock_timestamp() and not c.is_primary
      and not exists(select 1 from private.rental_agreement_application_links l where l.agreement_id=c.agreement_id)
      and ((a.status='open' and a.expires_at>clock_timestamp()) or (a.status='executed' and c.claimed_by is not null))
      for update of c;
    if not found then return null; end if;
  end if;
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
  if not found then return private.claim_standalone_agreement_slot(p_agreement_id); end if;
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
  if not found then
    -- A standalone agreement reports only the renters invited by email, and only to the issuing owner.
    if private.is_current_agreement_issuing_owner(v_agreement,auth.uid()) is distinct from true then return null; end if;
    select jsonb_agg(jsonb_build_object(
      'slotId',c.id,'email',c.expected_email,'state',case
        when d.status='delivered' then 'delivered'
        when d.status in ('bounced','complained','suppressed') then 'failed'
        when d.status='delayed' then 'delayed'
        when j.status='dead_letter' then 'failed'
        when d.status='accepted' or j.status='sent' then 'accepted'
        when j.status='failed' or (d.status='failed' and j.status in ('queued','processing')) then 'delayed'
        when j.status in ('queued','processing') then 'queued' end,
      'resendEligible',v_agreement.status='open' and v_agreement.expires_at>statement_timestamp()
        and c.expires_at>statement_timestamp()
        and not exists (select 1 from private.rental_agreement_signatures s
          where s.agreement_id=c.agreement_id and s.user_id=c.claimed_by)
    ) order by c.expected_email) into v_additional
    from private.rental_agreement_signer_claims c
    join private.notification_jobs j on j.id=c.notification_job_id and j.organization_id=c.organization_id
      and j.template_code='rental_agreement_signing_requested' and j.channel='email'
      and j.payload->>'agreementId'=c.agreement_id::text and j.recipient_address=c.expected_email
    left join lateral private.get_notification_delivery_state(j.id) d on true
    where c.agreement_id=v_agreement.id and c.organization_id=v_agreement.organization_id and not c.is_primary;
    if v_additional is null then return null; end if;
    return jsonb_build_object('agreementId',v_agreement.id,'state',null,'reissue',null,'resendEligible',false,
      'additional',v_additional);
  end if;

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

create or replace function private.resend_application_signer_invitation(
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
  if not found then
    return private.resend_standalone_signer_invitation(p_organization_id,p_agreement_id,p_operation_id,p_slot_id);
  end if;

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

commit;
