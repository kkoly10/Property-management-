begin;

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
  if v_document_type in ('signed_lease','lease','rental_agreement_source') then
    -- Write the shared marker so a reviewer on an older transaction snapshot
    -- cannot continue with a version no longer current.
    perform private.lock_authority_write('signed_document',new.document_id);
  end if;
  return new;
end;
$$;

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

  select array_agg(candidate.id order by candidate.id) into v_signers
  from (
    select u.id from auth.users u
    where lower(u.email)=any(v_emails) and u.email_confirmed_at is not null and u.id<>v_actor
    order by u.id for share
  ) candidate;
  if cardinality(v_signers) is distinct from cardinality(v_emails) or exists (
    select 1 from unnest(v_emails) p(email) where
      (select count(*) from auth.users u where lower(u.email)=p.email and u.email_confirmed_at is not null and u.id<>v_actor)<>1
  ) then
    raise exception using errcode='23514',message='AGREEMENT_SIGNERS_UNAVAILABLE';
  end if;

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
    select p_agreement_id,lessee,'lessee' from unnest(v_signers) s(lessee);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (p_organization_id,v_actor,'user','rental_agreement.issued','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('sourceVersionId',v_version.id,'unitId',v_unit.id,'requiredCount',cardinality(v_signers)+1,'landlordAuthorityConfirmed',true));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'rental_agreement.issued','rental_agreement',p_agreement_id,p_agreement_id,
      jsonb_build_object('agreementId',p_agreement_id,'unitId',v_unit.id));
  return jsonb_build_object('agreementId',p_agreement_id,'status','open','replayed',false);
end
$$;

commit;
