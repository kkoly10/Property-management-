begin;

-- The e-sign disclosure (version 1.0.0) tells every signer that "you will be shown a signing certificate
-- that records what you signed, when, and from where". Rental agreement signatures recorded the what and the
-- when, but not the where: unlike document signatures (sign_document), they kept no IP address or device.
-- Each new rental agreement signature now records both, as the server saw the request, and the sealed
-- signature record of an executed agreement (schemaVersion 2) carries them per signer. Signatures made
-- before this migration stay as recorded; their certificate says the location was not recorded.
--
-- The function body is 20261123055219's, unchanged except for the two new trailing inputs (defaulting to
-- null, so a caller still sending eight arguments keeps working during deploy), the two inserted columns,
-- and the two keys added to each signature in the record.

alter table private.rental_agreement_signatures
  add column if not exists ip_address inet,
  add column if not exists user_agent text check (user_agent is null or length(user_agent) between 1 and 1000);

drop function public.sign_rental_agreement(uuid,uuid,uuid,text,text,text,boolean,boolean);

create function public.sign_rental_agreement(
  p_verified_actor_id uuid,p_agreement_id uuid,p_source_version_id uuid,p_source_sha256 text,
  p_signed_name text,p_consent_version text,p_agreed boolean,p_intent_confirmed boolean,
  p_ip_address text default null,p_user_agent text default null
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_agreement private.rental_agreements%rowtype;
  v_signer private.rental_agreement_signers%rowtype;
  v_existing private.rental_agreement_signatures%rowtype;
  v_now timestamptz;
  v_evidence jsonb;
  v_digest text;
  v_link private.rental_agreement_application_links%rowtype;
  -- Where the signature came from, as the server saw the request. Not part of the replay comparison:
  -- a retry from another network is still the same signature.
  v_ip inet := private.safe_inet(p_ip_address);
  v_user_agent text := nullif(left(trim(coalesce(p_user_agent,'')),1000),'');
begin
  if not private.is_agreement_actor_verified(p_verified_actor_id) then
    raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN';
  end if;
  select * into v_signer from private.rental_agreement_signers s
  where s.agreement_id=p_agreement_id and s.user_id=p_verified_actor_id;
  if not found then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;
  if p_agreed is distinct from true or p_intent_confirmed is distinct from true
    or p_signed_name is null or length(trim(p_signed_name)) not between 2 and 160 then
    raise exception using errcode='22023',message='AGREEMENT_SIGNATURE_INVALID';
  end if;

  select * into strict v_agreement from private.rental_agreements a where a.id=p_agreement_id for update;
  if v_agreement.source_version_id is distinct from p_source_version_id
    or v_agreement.source_sha256 is distinct from p_source_sha256 then
    raise exception using errcode='23514',message='AGREEMENT_SOURCE_CHANGED';
  end if;
  select * into v_existing from private.rental_agreement_signatures sig
    where sig.agreement_id=p_agreement_id and sig.user_id=p_verified_actor_id;
  if found then
    if v_existing.signed_name is distinct from trim(p_signed_name) or v_existing.consent_version is distinct from p_consent_version then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object('agreementId',p_agreement_id,'status',v_agreement.status,'signedAt',v_existing.signed_at,
      'sourceVersionId',v_agreement.source_version_id,'capacity',v_signer.capacity,'actorId',p_verified_actor_id,'replayed',true);
  end if;
  if p_consent_version is distinct from private.agreement_disclosure_version() then
    raise exception using errcode='23514',message='AGREEMENT_DISCLOSURE_CHANGED';
  end if;
  if v_agreement.status<>'open' or v_agreement.expires_at<=clock_timestamp() then
    raise exception using errcode='23514',message='AGREEMENT_NOT_OPEN';
  end if;

  select * into v_link from private.rental_agreement_application_links l where l.agreement_id=p_agreement_id;
  if v_link.approved_terms_sha256 is not null and not exists (
    select 1 from public.rental_applications a join private.homeowner_lease_setups s
      on s.id=v_link.setup_id and s.source_rental_application_id=a.id and s.organization_id=a.organization_id
    where a.id=v_link.application_id and a.organization_id=v_link.organization_id and a.status='lease_preparation'
      and s.status='draft' and private.application_agreement_terms_digest(s.draft)=v_link.approved_terms_sha256
  ) then raise exception using errcode='23514',message='APPLICATION_AGREEMENT_TERMS_LOCKED'; end if;
  if v_link.approved_terms_sha256 is not null and v_signer.capacity='lessee' and not exists (
    select 1 from auth.users u where u.id=p_verified_actor_id and u.email_confirmed_at is not null
      and lower(trim(u.email))=v_signer.email_at_issue
  ) then raise exception using errcode='42501',message='AGREEMENT_FORBIDDEN'; end if;

  -- An issued pre-tenancy agreement carries no apartment or finance access. The current active
  -- landlord retains authority until the package closes. Signers bind only the exact clean source.
  perform 1 from public.organization_memberships m
  where m.organization_id=v_agreement.organization_id and m.user_id=v_agreement.created_by
    and m.status='active' and m.role_code='org_owner' and m.starts_at<=clock_timestamp()
    and (m.ends_at is null or m.ends_at>clock_timestamp())
  for share;
  if not found then raise exception using errcode='23514',message='AGREEMENT_LANDLORD_UNAVAILABLE'; end if;
  perform 1 from public.document_versions v join public.documents d on d.id=v.document_id and d.organization_id=v.organization_id
  where v.id=v_agreement.source_version_id and v.organization_id=v_agreement.organization_id
    and d.status='active' and v.storage_bucket='private-documents' and v.upload_status='clean'
    and lower(v.sha256_hex)=v_agreement.source_sha256
  for share of v,d;
  if not found then raise exception using errcode='23514',message='AGREEMENT_SOURCE_UNAVAILABLE'; end if;
  v_now := clock_timestamp();
  if v_agreement.expires_at<=v_now then raise exception using errcode='23514',message='AGREEMENT_NOT_OPEN'; end if;

  insert into private.rental_agreement_signatures(agreement_id,user_id,signed_name,consent_version,signed_at,ip_address,user_agent)
    values (p_agreement_id,p_verified_actor_id,trim(p_signed_name),p_consent_version,v_now,v_ip,v_user_agent);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (v_agreement.organization_id,p_verified_actor_id,'user','rental_agreement.signed','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('participantId',v_signer.participant_id,'capacity',v_signer.capacity,'sourceVersionId',v_agreement.source_version_id));

  if not exists(select 1 from private.rental_agreement_signer_claims c
    where c.agreement_id=p_agreement_id and c.claimed_by is null) and not exists (
    select 1 from private.rental_agreement_signers s where s.agreement_id=p_agreement_id and not exists (
      select 1 from private.rental_agreement_signatures sig where sig.agreement_id=s.agreement_id and sig.user_id=s.user_id
    )
  ) then
    select jsonb_build_object(
      'schemaVersion',2,'agreementId',p_agreement_id,'unitId',v_agreement.unit_id,
      'title',v_agreement.title,'propertyLabel',v_agreement.property_label,'unitLabel',v_agreement.unit_label,
      'sourceVersionId',v_agreement.source_version_id,'sourceSha256',v_agreement.source_sha256,
      'issuedAt',v_agreement.issued_at,'executedAt',v_now,
      'intent','I have read and agree to this document, and I intend my electronic signature to bind me to it.',
      'signatures',jsonb_agg(jsonb_build_object(
        'participantId',s.participant_id,'capacity',s.capacity,'name',sig.signed_name,
        'consentVersion',sig.consent_version,'signedAt',sig.signed_at,
        'ipAddress',host(sig.ip_address),'userAgent',sig.user_agent
      ) order by sig.signed_at,s.participant_id)
    ) into v_evidence
    from private.rental_agreement_signers s
    join private.rental_agreement_signatures sig on sig.agreement_id=s.agreement_id and sig.user_id=s.user_id
    where s.agreement_id=p_agreement_id;
    if v_link.approved_terms_sha256 is not null then
      v_evidence:=v_evidence||jsonb_build_object('approvedTermsSha256',v_link.approved_terms_sha256,
        'approvedSetupRevision',v_link.approved_setup_revision,'approvedCurrency',v_link.approved_currency);
    end if;
    v_digest := encode(sha256(convert_to(v_evidence::text,'UTF8')),'hex');
    update private.rental_agreements set status='executed',closed_at=v_now,closed_by=p_verified_actor_id,
      evidence=v_evidence,evidence_sha256=v_digest where id=p_agreement_id
      returning * into v_agreement;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
      values (v_agreement.organization_id,p_verified_actor_id,'user','rental_agreement.executed','rental_agreement',p_agreement_id,p_agreement_id,
        jsonb_build_object('sourceVersionId',v_agreement.source_version_id,'evidenceSha256',v_digest));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
      values (v_agreement.organization_id,'rental_agreement.executed','rental_agreement',p_agreement_id,p_agreement_id,
        jsonb_build_object('agreementId',p_agreement_id,'unitId',v_agreement.unit_id,'evidenceSha256',v_digest));
  end if;
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(v_agreement.organization_id,'rental_agreement.signed','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('participantId',v_signer.participant_id,'status',v_agreement.status));
  return jsonb_build_object('agreementId',p_agreement_id,'status',v_agreement.status,'signedAt',v_now,
    'sourceVersionId',v_agreement.source_version_id,'capacity',v_signer.capacity,'actorId',p_verified_actor_id,'replayed',false);
end
$$;
revoke all on function public.sign_rental_agreement(uuid,uuid,uuid,text,text,text,boolean,boolean,text,text) from public,anon,authenticated;
grant execute on function public.sign_rental_agreement(uuid,uuid,uuid,text,text,text,boolean,boolean,text,text) to service_role;

commit;
