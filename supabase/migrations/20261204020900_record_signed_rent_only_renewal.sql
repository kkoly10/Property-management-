begin;

alter table private.tenancy_renewals
  add column amended_rent_minor bigint check (amended_rent_minor between 1 and 9007199254740991),
  add column reviewed_term_sha256 text check (reviewed_term_sha256 ~ '^[a-f0-9]{64}$'),
  add column approval_sha256 text check (approval_sha256 ~ '^[a-f0-9]{64}$'),
  add constraint renewal_amended_approval_complete
    check ((amended_rent_minor is null)=(reviewed_term_sha256 is null)
      and (amended_rent_minor is null)=(approval_sha256 is null));

create function private.is_rent_change_renewal_owner(p_org uuid)
returns boolean language sql set search_path='' as $$
  select private.is_agreement_actor_verified(auth.uid()) and exists (
    select 1 from public.organization_memberships m
    where m.organization_id=p_org and m.user_id=auth.uid() and m.role_code='org_owner'
      and m.status='active' and m.starts_at<=clock_timestamp()
      and (m.ends_at is null or m.ends_at>clock_timestamp())
  )
$$;
revoke all on function private.is_rent_change_renewal_owner(uuid) from public,anon,authenticated,service_role;

create function private.renewal_party_set(p_t public.tenancies,p_date date)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('personId',m.person_id,'responsible',m.is_financially_responsible,
    'primaryContact',m.is_primary_contact) order by m.person_id,m.starts_on),'[]'::jsonb)
  from public.household_members m join public.people p on p.organization_id=m.organization_id and p.id=m.person_id
  where m.organization_id=p_t.organization_id and m.household_id=p_t.household_id and p.archived_at is null
    and m.starts_on<=p_date and (m.ends_on is null or m.ends_on>=p_date)
$$;
revoke all on function private.renewal_party_set(public.tenancies,date) from public,anon,authenticated,service_role;

-- Hash the contract, pinned evidence and billing anchor. Pending payments and
-- advancement of the old schedule's next-run pointer are independent.
create function private.renewal_rent_change_review(
  p_t public.tenancies,p_l public.leases,p_s public.charge_schedules
) returns text language sql stable set search_path='' as $$
  select case when p_t.status='active' and p_l.status='active' and p_l.household_id=p_t.household_id
    and p_l.end_date is not null and isfinite(p_l.end_date) and p_l.rent_amount_minor>0
    and p_s.id is not null and p_s.charge_type='rent' and p_s.tenancy_id=p_t.id
    and p_s.ends_on=p_l.end_date and p_s.amount_minor=p_l.rent_amount_minor and p_s.currency_code=p_l.currency_code
    and p_s.cadence=p_l.rent_frequency and p_s.due_day is not null and p_s.status in ('active','ended')
    and p_s.receivable_account_id=p_t.receivable_account_id
    and private.first_renewal_rent_date(p_s.cadence,p_s.starts_on,p_s.due_day,p_l.end_date+1)=p_l.end_date+1
    and prior.parties=next.parties and prior.parties @> '[{"responsible":true}]'::jsonb
    and proof.sha256_hex is not null then
    encode(sha256(convert_to(jsonb_build_array(p_t.organization_id,p_t.id,p_t.property_id,p_t.unit_id,
      p_t.household_id,p_t.receivable_account_id,p_l.id,p_l.start_date,p_l.end_date,p_l.rent_amount_minor,
      p_l.currency_code,p_l.rent_frequency,p_l.signed_document_version_id,proof.sha256_hex,
      p_s.id,p_s.accounting_book_id,p_s.starts_on,p_s.ends_on,p_s.due_day,prior.parties)::text,'UTF8')),'hex')
    end
  from lateral (select private.renewal_party_set(p_t,p_l.end_date) as parties) prior
  cross join lateral (select private.renewal_party_set(p_t,p_l.end_date+1) as parties) next
  left join lateral (
    select dv.sha256_hex from public.document_versions dv join public.documents d
      on d.id=dv.document_id and d.organization_id=dv.organization_id
    where dv.id=p_l.signed_document_version_id and dv.organization_id=p_t.organization_id
      and dv.upload_status='clean' and dv.storage_bucket='private-documents' and dv.mime_type='application/pdf'
      and d.tenancy_id=p_t.id and d.property_id=p_t.property_id and d.status='active'
      and (d.unit_id is null or d.unit_id=p_t.unit_id) and d.document_type in ('signed_lease','lease')
  ) proof on true
$$;
revoke all on function private.renewal_rent_change_review(public.tenancies,public.leases,public.charge_schedules)
  from public,anon,authenticated,service_role;

create function private.renewal_amended_approval(
  p_id uuid,p_review text,p_rent bigint,p_version uuid,p_pdf_sha256 text,p_start date,p_end date,p_first_charge date
) returns text language sql immutable set search_path='' as $$
  select encode(sha256(convert_to(jsonb_build_array(
    p_id,p_review,p_rent,p_version,p_pdf_sha256,p_start,p_end,p_first_charge
  )::text,'UTF8')),'hex')
$$;
revoke all on function private.renewal_amended_approval(uuid,text,bigint,uuid,text,date,date,date)
  from public,anon,authenticated,service_role;

create or replace function public.get_tenancy_renewal(p_organization_id uuid,p_tenancy_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_t public.tenancies%rowtype;
  v_l public.leases%rowtype;
  v_p public.properties%rowtype;
  v_schedule public.charge_schedules%rowtype;
  v_manage boolean;
  v_today date;
  v_docs jsonb;
  v_review text;
  v_renewal_owner boolean;
begin
  select * into v_t from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
  if not found then raise exception using errcode='P0002',message='RENEWAL_TENANCY_NOT_FOUND'; end if;
  select * into strict v_l from public.leases where id=v_t.lease_id and organization_id=p_organization_id;
  select * into strict v_p from public.properties where id=v_t.property_id and organization_id=p_organization_id;
  select * into v_schedule from public.charge_schedules s where s.organization_id=p_organization_id
    and s.tenancy_id=p_tenancy_id and s.charge_type='rent' and s.ends_on=v_l.end_date
    order by s.created_at desc,s.id limit 1;
  v_today:=(now() at time zone v_p.time_zone)::date;
  v_manage:=private.has_property_access(v_t.property_id,'lease.manage')
    and private.has_property_access(v_t.property_id,'finance.manage')
    and private.has_property_access(v_t.property_id,'documents.manage');
  v_renewal_owner:=v_manage and private.is_rent_change_renewal_owner(p_organization_id);
  if v_renewal_owner and v_l.end_date>=v_today then
    v_review:=private.renewal_rent_change_review(v_t,v_l,v_schedule);
  end if;
  if v_manage and v_t.status='active' then
    select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'documentId',d.id,'label',d.title||' · version '||v.version_number)
      order by d.title,v.version_number),'[]'::jsonb) into v_docs
    from public.documents d join public.document_versions v on v.document_id=d.id and v.organization_id=d.organization_id
    where d.organization_id=p_organization_id and d.property_id=v_t.property_id
      and (d.unit_id is null or d.unit_id=v_t.unit_id) and d.tenancy_id is null and d.status='active'
      and d.document_type='signed_lease' and v.upload_status='clean' and v.mime_type='application/pdf'
      and v.storage_bucket='private-documents' and v.sha256_hex is not null
      and not exists(select 1 from public.document_versions later where later.document_id=d.id and later.version_number>v.version_number)
      and not exists(select 1 from private.rental_agreement_filings f where f.document_id=d.id)
      and not exists(select 1 from private.tenancy_renewals r where r.document_id=d.id and r.state<>'canceled');
  end if;
  return jsonb_build_object('tenancyId',v_t.id,'tenancyStatus',v_t.status,'householdName',(select h.display_name
      from public.households h where h.organization_id=p_organization_id and h.id=v_t.household_id),
    'propertyName',v_p.name,'currentLeaseId',v_l.id,'currentStart',v_l.start_date,'currentEnd',v_l.end_date,
    'renewalStart',v_l.end_date+1,
    'localToday',v_today,'rentMinor',v_l.rent_amount_minor::text,'currency',v_l.currency_code,'cadence',v_l.rent_frequency,
    'firstContinuingChargeOn',case when v_l.rent_amount_minor>0 then
      private.first_renewal_rent_date(v_schedule.cadence,v_schedule.starts_on,v_schedule.due_day,v_l.end_date+1) end,
    'rentChange',case when v_renewal_owner then jsonb_build_object('revision',v_review,
      'mfaVerified',coalesce(auth.jwt()->>'aal','aal1')='aal2') end,
    'canManage',v_manage,'canSchedule',coalesce(v_manage and v_t.status='active' and v_l.status='active' and v_l.end_date>=v_today
      and v_schedule.id is not null and v_schedule.due_day is not null and v_schedule.cadence<>'custom'
      and v_schedule.status in ('active','ended')
      and v_t.possession_end=v_l.end_date,false),'documents',coalesce(v_docs,'[]'::jsonb),
    'renewals',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'state',r.state,'startOn',r.start_on,'endOn',r.end_on,
      'priorStart',prior.start_date,'priorEnd',prior.end_date,'firstChargeOn',r.first_charge_on,'effectiveAt',r.effective_at)
      ||case when r.amended_rent_minor is null then '{}'::jsonb else jsonb_build_object('amendedRent',jsonb_build_object(
        'amountMinor',r.amended_rent_minor::text,'approvalRevision',r.approval_sha256),
        'signedDocument',case when v_manage then jsonb_build_object('documentId',r.document_id,'versionId',r.document_version_id) end) end
      order by r.created_at desc,r.id) from private.tenancy_renewals r
      join public.leases prior on prior.organization_id=r.organization_id and prior.id=r.prior_lease_id
      where r.organization_id=p_organization_id and r.tenancy_id=p_tenancy_id),'[]'::jsonb));
end
$$;

create function private.transition_signed_tenancy_renewal(
  p_organization_id uuid,p_tenancy_id uuid,p_action text,p_operation_key uuid,p_renewal_id uuid,
  p_prior_lease_id uuid,p_end_on date,p_first_charge_on date,p_document_version_id uuid,p_confirmed boolean,
  p_amended_rent_minor bigint,p_expected_revision text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_t public.tenancies%rowtype;
  v_l public.leases%rowtype;
  v_p public.properties%rowtype;
  v_s public.charge_schedules%rowtype;
  v_r private.tenancy_renewals%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_document_id uuid;
  v_version_id uuid;
  v_new_lease uuid;
  v_new_schedule uuid;
  v_today date;
  v_start date;
  v_hash text;
  v_scope text;
  v_event text;
  v_response jsonb;
  v_amendment boolean:=p_expected_revision is not null or p_amended_rent_minor is not null;
  v_approved_id uuid;
  v_review text;
  v_approval text;
  v_pdf_sha256 text;
  v_term_rent_minor bigint;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_operation_key is null or p_action is null or p_action not in ('schedule','apply','cancel')
    or (p_action='schedule' and (p_renewal_id is not null or p_prior_lease_id is null or p_end_on is null
      or p_end_on not between date '0001-01-01' and date '9999-12-31'
      or p_document_version_id is null or p_confirmed is distinct from true))
    or (p_action<>'schedule' and (p_renewal_id is null or p_prior_lease_id is not null or p_end_on is not null
      or p_first_charge_on is not null or p_document_version_id is not null or coalesce(p_confirmed,false)))
    or (p_first_charge_on is not null and not isfinite(p_first_charge_on))
    or (v_amendment and (coalesce(p_expected_revision,'') !~ '^[a-f0-9]{64}$'
      or (p_action='schedule' and coalesce(p_amended_rent_minor,0) not between 1 and 9007199254740991)
      or (p_action<>'schedule' and p_amended_rent_minor is not null)))
  then raise exception using errcode='22023',message='INVALID_RENEWAL_REQUEST'; end if;

  select * into v_t from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and private.has_property_access(t.property_id,'lease.manage') and private.has_property_access(t.property_id,'finance.manage')
    and private.has_property_access(t.property_id,'documents.manage');
  if not found then raise exception using errcode='P0002',message='RENEWAL_TENANCY_NOT_FOUND'; end if;
  if v_amendment then
    perform private.enter_organization_context(p_organization_id);
    perform private.lock_authority_write('staff',p_organization_id);
    if not private.is_rent_change_renewal_owner(p_organization_id) then
      raise exception using errcode='42501',message='RENEWAL_OWNER_APPROVAL_REQUIRED';
    end if;
    if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then
      raise exception using errcode='42501',message='MFA_REQUIRED';
    end if;
  end if;
  v_scope:='user:'||v_actor::text;
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_tenancy_id,p_action,p_renewal_id,p_prior_lease_id,p_end_on,
    p_first_charge_on,p_document_version_id,coalesce(p_confirmed,false))::text,'UTF8')),'hex');
  if v_amendment then
    v_hash:=encode(sha256(convert_to(jsonb_build_array(v_hash,p_expected_revision,p_amended_rent_minor)::text,'UTF8')),'hex');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(concat_ws('|',p_organization_id,v_scope,'TransitionTenancyRenewal',p_operation_key),0));
  if not (private.has_property_access(v_t.property_id,'lease.manage') and private.has_property_access(v_t.property_id,'finance.manage')
    and private.has_property_access(v_t.property_id,'documents.manage')) then
    raise exception using errcode='P0002',message='RENEWAL_TENANCY_NOT_FOUND';
  end if;
  select * into v_previous from private.idempotency_records i where i.organization_id=p_organization_id and i.actor_scope=v_scope
    and i.route='TransitionTenancyRenewal' and i.idempotency_key=p_operation_key::text;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='RENEWAL_RETRY_CONFLICT'; end if;
    return v_previous.response_body;
  end if;

  perform 1 from public.units u where u.organization_id=p_organization_id and u.id=v_t.unit_id for no key update;
  select * into strict v_t from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and private.has_property_access(t.property_id,'lease.manage') and private.has_property_access(t.property_id,'finance.manage')
    and private.has_property_access(t.property_id,'documents.manage') for no key update;
  select * into strict v_p from public.properties where id=v_t.property_id and organization_id=p_organization_id;
  select * into strict v_l from public.leases where id=v_t.lease_id and organization_id=p_organization_id;
  v_today:=(clock_timestamp() at time zone v_p.time_zone)::date;

  if p_action='schedule' then
    if v_t.status<>'active' or v_l.status<>'active' or v_l.id<>p_prior_lease_id or v_l.end_date is null
      or v_l.end_date<v_today or v_t.possession_end is distinct from v_l.end_date
      or exists(select 1 from private.tenancy_renewals r where r.tenancy_id=v_t.id and r.state='scheduled') then
      raise exception using errcode='23514',message='RENEWAL_TERM_UNAVAILABLE';
    end if;
    v_start:=v_l.end_date+1;
    if p_end_on<v_start then raise exception using errcode='22023',message='RENEWAL_DATE_INVALID'; end if;
    select * into v_s from public.charge_schedules s where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id
      and s.charge_type='rent' and s.ends_on=v_l.end_date and s.amount_minor=v_l.rent_amount_minor
      and s.currency_code=v_l.currency_code and s.cadence=v_l.rent_frequency and s.cadence<>'custom'
      and s.receivable_account_id=v_t.receivable_account_id and s.accounting_book_id=v_p.accounting_book_id
      and s.due_day is not null and s.status in ('active','ended') order by s.created_at desc,s.id limit 1 for no key update;
    if not found or exists(select 1 from public.charge_schedules s where s.tenancy_id=v_t.id and s.charge_type='rent'
      and s.id<>v_s.id and (s.ends_on=v_l.end_date or s.status in ('active','paused','draft'))) then
      raise exception using errcode='23514',message='RENEWAL_RENT_SCHEDULE_UNAVAILABLE';
    end if;
    if v_l.rent_amount_minor=0 then
      if p_first_charge_on is not null then raise exception using errcode='22023',message='RENEWAL_FIRST_CHARGE_INVALID'; end if;
    elsif p_first_charge_on is distinct from private.first_renewal_rent_date(v_s.cadence,v_s.starts_on,v_s.due_day,v_start)
      or p_first_charge_on is null or p_first_charge_on>p_end_on then
      raise exception using errcode='22023',message='RENEWAL_FIRST_CHARGE_INVALID';
    end if;
    v_document_id:=(select dv.document_id from public.document_versions dv
      where dv.organization_id=p_organization_id and dv.id=p_document_version_id);
    v_version_id:=p_document_version_id;
  else
    select * into v_r from private.tenancy_renewals r where r.organization_id=p_organization_id and r.tenancy_id=p_tenancy_id
      and r.id=p_renewal_id for update;
    if not found or v_r.state<>'scheduled' or v_r.prior_lease_id<>v_t.lease_id then
      raise exception using errcode='23514',message='RENEWAL_TERM_UNAVAILABLE';
    end if;
    if (v_r.amended_rent_minor is not null) is distinct from v_amendment
      or (v_amendment and p_expected_revision is distinct from v_r.approval_sha256) then
      raise exception using errcode='40001',message='RENEWAL_APPROVAL_CHANGED';
    end if;
    v_document_id:=v_r.document_id;
    v_version_id:=v_r.document_version_id;
  end if;

  if p_action<>'cancel' then
    -- Respect canonical unit and rent scheduling, without taking a stronger
    -- parent lock than required for concurrent charge FK checks.
    if not exists(select 1 from public.accounting_books b join public.receivable_accounts a
      on a.organization_id=b.organization_id and a.accounting_book_id=b.id
      where b.organization_id=p_organization_id and b.id=v_p.accounting_book_id and b.status='open'
        and a.id=v_t.receivable_account_id and a.status='active' and a.currency_code=v_l.currency_code
        and b.functional_currency_code=v_l.currency_code)
      or v_p.archived_at is not null or v_p.status='archived'
      or not exists(select 1 from public.units u where u.id=v_t.unit_id and u.organization_id=p_organization_id
        and u.operational_status='active' and u.archived_at is null) then
      raise exception using errcode='23514',message='RENEWAL_TENANCY_UNAVAILABLE';
    end if;
    perform 1 from public.documents d join public.document_versions dv on dv.document_id=d.id and dv.organization_id=d.organization_id
      where d.id=v_document_id and d.organization_id=p_organization_id and d.property_id=v_t.property_id
        and (d.unit_id is null or d.unit_id=v_t.unit_id) and d.tenancy_id is null and d.status='active'
        and d.document_type='signed_lease' and dv.id=v_version_id and dv.upload_status='clean' and dv.mime_type='application/pdf'
        and dv.storage_bucket='private-documents'
        and dv.sha256_hex is not null and not exists(select 1 from public.document_versions later
          where later.document_id=d.id and later.version_number>dv.version_number)
        and not exists(select 1 from private.rental_agreement_filings f where f.document_id=d.id)
      for no key update of d,dv;
    if not found then raise exception using errcode='23514',message='RENEWAL_DOCUMENT_NOT_READY'; end if;
    if v_amendment then
      perform private.lock_authority_write('signed_document',v_document_id);
      select dv.sha256_hex into strict v_pdf_sha256 from public.document_versions dv
      where dv.organization_id=p_organization_id and dv.id=v_version_id and dv.document_id=v_document_id;
      if exists(select 1 from public.document_versions chosen join public.document_versions newer
        on newer.organization_id=chosen.organization_id and newer.document_id=chosen.document_id
        and newer.version_number>chosen.version_number
        where chosen.id=v_version_id and chosen.organization_id=p_organization_id) then
        raise exception using errcode='23514',message='RENEWAL_DOCUMENT_NOT_READY';
      end if;
    end if;
  end if;

  if v_amendment and p_action<>'cancel' then
    perform 1 from public.document_versions dv join public.documents d
      on d.id=dv.document_id and d.organization_id=dv.organization_id
    where dv.id=v_l.signed_document_version_id and dv.organization_id=p_organization_id
    for share of d,dv;
    perform 1 from public.households h where h.organization_id=p_organization_id and h.id=v_t.household_id for update;
    perform 1 from public.household_members m join public.people p
      on p.id=m.person_id and p.organization_id=m.organization_id
    where m.organization_id=p_organization_id and m.household_id=v_t.household_id
    order by m.person_id,m.starts_on for share of m,p;
  end if;
  if v_amendment then
    if not private.is_rent_change_renewal_owner(p_organization_id) then
      raise exception using errcode='42501',message='RENEWAL_OWNER_APPROVAL_REQUIRED';
    end if;
    v_today:=(clock_timestamp() at time zone v_p.time_zone)::date;
  end if;

  if p_action='schedule' then
    if v_amendment then
      v_review:=private.renewal_rent_change_review(v_t,v_l,v_s);
      if p_expected_revision is distinct from v_review then
        raise exception using errcode='40001',message='RENEWAL_APPROVAL_CHANGED';
      end if;
      if p_amended_rent_minor=v_l.rent_amount_minor or p_first_charge_on is distinct from v_start
        or v_start<=v_today
        or exists(select 1 from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=v_t.id
          and c.charge_type='rent' and c.status<>'voided' and c.due_date between v_start and p_end_on)
        or exists(select 1 from public.household_members m where m.organization_id=p_organization_id
          and m.household_id=v_t.household_id
          and (m.starts_on>v_start and m.starts_on<=p_end_on or m.ends_on>=v_start and m.ends_on<p_end_on)) then
        raise exception using errcode='23514',message='RENEWAL_RENT_CHANGE_UNAVAILABLE';
      end if;
      v_approved_id:=gen_random_uuid();
      v_approval:=private.renewal_amended_approval(v_approved_id,v_review,p_amended_rent_minor,v_version_id,v_pdf_sha256,
        v_start,p_end_on,p_first_charge_on);
    end if;
    -- The W3 exclusion constraint makes this reservation race with other
    -- households under the same unit lock. The old signed term is untouched.
    update public.tenancies set possession_end=p_end_on,updated_at=now() where id=v_t.id;
    insert into private.tenancy_renewals(organization_id,tenancy_id,prior_lease_id,document_id,document_version_id,
      prior_schedule_id,start_on,end_on,first_charge_on,created_by,amended_rent_minor,reviewed_term_sha256,approval_sha256,id)
    values(p_organization_id,v_t.id,v_l.id,v_document_id,v_version_id,v_s.id,v_start,p_end_on,p_first_charge_on,v_actor,
      p_amended_rent_minor,v_review,v_approval,coalesce(v_approved_id,gen_random_uuid()))
    returning * into v_r;
  elsif p_action='cancel' then
    if v_t.status<>'closed' then
      update public.tenancies set possession_end=v_l.end_date,updated_at=now() where id=v_t.id and possession_end=v_r.end_on;
    end if;
    update private.tenancy_renewals set state='canceled',canceled_at=now() where id=v_r.id returning * into v_r;
  else
    if v_t.status<>'active' or v_l.status<>'active' or v_t.possession_end is distinct from v_r.end_on
      or v_today<v_r.start_on or v_today>v_r.end_on
      or (v_amendment and v_today<>v_r.start_on) then
      raise exception using errcode='23514',message='RENEWAL_EFFECTIVE_DATE_UNAVAILABLE';
    end if;
    select * into v_s from public.charge_schedules s where s.id=v_r.prior_schedule_id and s.organization_id=p_organization_id
      and s.tenancy_id=v_t.id and s.ends_on=v_l.end_date and s.amount_minor=v_l.rent_amount_minor
      and s.currency_code=v_l.currency_code and s.cadence=v_l.rent_frequency
      and s.receivable_account_id=v_t.receivable_account_id and s.accounting_book_id=v_p.accounting_book_id
      and s.due_day is not null and s.status in ('active','ended') for no key update;
    if not found or (v_r.first_charge_on is not null and (v_r.first_charge_on<v_today
      or v_r.first_charge_on is distinct from private.first_renewal_rent_date(v_s.cadence,v_s.starts_on,v_s.due_day,v_r.start_on)))
      or exists(select 1 from public.charge_schedules s where s.tenancy_id=v_t.id and s.charge_type='rent'
        and s.id<>v_s.id and (s.ends_on=v_l.end_date or s.status in ('active','paused','draft'))) then
      raise exception using errcode='23514',message='RENEWAL_RENT_SCHEDULE_UNAVAILABLE';
    end if;
    if v_amendment then
      v_review:=private.renewal_rent_change_review(v_t,v_l,v_s);
      if v_review is distinct from v_r.reviewed_term_sha256
        or private.renewal_amended_approval(v_r.id,v_review,v_r.amended_rent_minor,v_version_id,v_pdf_sha256,
          v_r.start_on,v_r.end_on,v_r.first_charge_on) is distinct from v_r.approval_sha256
        or exists(select 1 from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=v_t.id
          and c.charge_type='rent' and c.status<>'voided' and c.due_date between v_r.start_on and v_r.end_on)
        or exists(select 1 from public.household_members m where m.organization_id=p_organization_id
          and m.household_id=v_t.household_id
          and (m.starts_on>v_r.start_on and m.starts_on<=v_r.end_on or m.ends_on>=v_r.start_on and m.ends_on<v_r.end_on)) then
        raise exception using errcode='40001',message='RENEWAL_APPROVAL_CHANGED';
      end if;
    end if;
    v_term_rent_minor:=coalesce(v_r.amended_rent_minor,v_l.rent_amount_minor);
    insert into public.leases(organization_id,property_id,unit_id,household_id,country_profile_id,source,start_date,end_date,
      rent_amount_minor,currency_code,rent_frequency,status,supersedes_lease_id,signed_document_version_id,created_by)
    values(p_organization_id,v_t.property_id,v_t.unit_id,v_t.household_id,v_l.country_profile_id,'operator_supplied',
      v_r.start_on,v_r.end_on,v_term_rent_minor,v_l.currency_code,v_l.rent_frequency,'active',v_l.id,v_version_id,v_actor)
    returning id into v_new_lease;
    update public.leases set status='superseded',updated_at=now() where id=v_l.id;
    update public.tenancies set lease_id=v_new_lease,updated_at=now() where id=v_t.id;
    update private.tenancy_renewals set state='effective',lease_id=v_new_lease,effective_at=now()
      where id=v_r.id returning * into v_r;
    update public.documents set tenancy_id=p_tenancy_id,unit_id=v_t.unit_id,operator_supplied_unverified=true
      where id=v_document_id;
    -- A pending old-term run can still post within its original dates. The
    -- new schedule starts only on the next confirmed date in the new term.
    insert into public.charge_schedules(organization_id,accounting_book_id,tenancy_id,receivable_account_id,charge_type,
      amount_minor,currency_code,cadence,due_day,starts_on,ends_on,next_run_on,status)
    values(p_organization_id,v_s.accounting_book_id,v_t.id,v_t.receivable_account_id,'rent',v_term_rent_minor,v_s.currency_code,
      v_s.cadence,v_s.due_day,coalesce(v_r.first_charge_on,v_r.start_on),v_r.end_on,v_r.first_charge_on,
      case when v_r.first_charge_on is null then 'ended' else 'active' end) returning id into v_new_schedule;
  end if;

  v_event:='tenancy.renewal_'||v_r.state;
  v_response:=jsonb_build_object('tenancyId',v_t.id,'renewalId',v_r.id,'state',v_r.state,'leaseId',v_r.lease_id,
    'startOn',v_r.start_on,'endOn',v_r.end_on)
    ||case when v_r.amended_rent_minor is null then '{}'::jsonb else jsonb_build_object('amendedRent',jsonb_build_object(
      'amountMinor',v_r.amended_rent_minor::text,'approvalRevision',v_r.approval_sha256)) end;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,v_actor,'user',v_event,'tenancy_renewal',v_r.id,p_operation_key,
      v_response||jsonb_build_object('documentVersionId',v_r.document_version_id,'chargeScheduleId',v_new_schedule)
      ||case when not v_amendment then '{}'::jsonb else jsonb_build_object('reviewedTermRevision',v_r.reviewed_term_sha256,
        'currency',v_l.currency_code,'cadence',v_l.rent_frequency,'priorRentMinor',v_l.rent_amount_minor::text) end);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(p_organization_id,v_event,'tenancy_renewal',v_r.id,p_operation_key,v_response);
  insert into private.idempotency_records(organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,
    state,response_status,response_body,resource_type,resource_id,completed_at,expires_at)
    values(p_organization_id,v_actor,v_scope,'TransitionTenancyRenewal',p_operation_key::text,v_hash,
      'completed',200,v_response,'tenancy_renewal',v_r.id,now(),'infinity');
  return v_response;
end
$$;

revoke all on function private.transition_signed_tenancy_renewal(uuid,uuid,text,uuid,uuid,uuid,date,date,uuid,boolean,bigint,text)
  from public,anon,authenticated,service_role;

create or replace function public.transition_tenancy_renewal(
  p_organization_id uuid,p_tenancy_id uuid,p_action text,p_operation_key uuid,p_renewal_id uuid,
  p_prior_lease_id uuid,p_end_on date,p_first_charge_on date,p_document_version_id uuid,p_confirmed boolean
) returns jsonb language sql security definer set search_path='' as $$
  select private.transition_signed_tenancy_renewal(p_organization_id,p_tenancy_id,p_action,p_operation_key,p_renewal_id,
    p_prior_lease_id,p_end_on,p_first_charge_on,p_document_version_id,p_confirmed,null,null)
$$;

create function public.transition_tenancy_renewal(
  p_organization_id uuid,p_tenancy_id uuid,p_action text,p_operation_key uuid,p_renewal_id uuid,
  p_prior_lease_id uuid,p_end_on date,p_first_charge_on date,p_document_version_id uuid,p_confirmed boolean,
  p_amended_rent_minor bigint,p_expected_revision text
) returns jsonb language sql security definer set search_path='' as $$
  select private.transition_signed_tenancy_renewal(p_organization_id,p_tenancy_id,p_action,p_operation_key,p_renewal_id,
    p_prior_lease_id,p_end_on,p_first_charge_on,p_document_version_id,p_confirmed,p_amended_rent_minor,p_expected_revision)
$$;
revoke all on function public.transition_tenancy_renewal(uuid,uuid,text,uuid,uuid,uuid,date,date,uuid,boolean,bigint,text)
  from public,anon,authenticated,service_role;
grant execute on function public.transition_tenancy_renewal(uuid,uuid,text,uuid,uuid,uuid,date,date,uuid,boolean,bigint,text)
  to authenticated;

commit;
