begin;

-- Application admission and collection of applicant evidence are independent.
-- Professional listings accept contact applications through the existing
-- verification engine while document intake stays on its existing path.
create or replace function private.workspace_rental_applications_enabled(p_organization_id uuid)
returns boolean language sql stable set search_path='' as $$
  select private.workspace_rental_listing_public(p_organization_id);
$$;

create function private.workspace_rental_application_evidence_enabled(p_organization_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from public.organizations o where o.id=p_organization_id and o.customer_path='self_managing');
$$;
revoke all on function private.workspace_rental_application_evidence_enabled(uuid) from public,anon,authenticated,service_role;

create function private.require_rental_application_lease_scope(p_organization_id uuid,p_unit_id uuid)
returns uuid language plpgsql stable security definer set search_path='' as $$
declare
  v_property_id uuid;
begin
  if private.workspace_rental_application_evidence_enabled(p_organization_id) then
    return private.require_homeowner_lease_scope(p_organization_id,p_unit_id);
  end if;
  perform private.enter_organization_context(p_organization_id);
  select u.property_id into v_property_id from public.units u
  join public.properties p on p.organization_id=u.organization_id and p.id=u.property_id
  join public.organizations o on o.id=u.organization_id and o.customer_path='property_manager'
  where u.organization_id=p_organization_id and u.id=p_unit_id and u.archived_at is null
    and u.operational_status='active' and p.archived_at is null and p.status<>'archived'
    and private.can_manage_workspace_rental_listing(p_organization_id,u.property_id)
    and private.can_manage_rental_agreement(p_organization_id,u.property_id);
  if not found then raise exception using errcode='42501',message='APPLICATION_LEASE_AUTHORITY_REQUIRED'; end if;
  return v_property_id;
end;
$$;
revoke all on function private.require_rental_application_lease_scope(uuid,uuid) from public,anon,authenticated,service_role;

create function private.require_application_episode_scope(
  p_organization_id uuid,p_unit_id uuid,p_setup_id uuid,p_application_id uuid
) returns uuid language plpgsql stable security definer set search_path='' as $$
declare
  v_property_id uuid;
begin
  v_property_id:=private.require_rental_application_lease_scope(p_organization_id,p_unit_id);
  if private.workspace_rental_application_evidence_enabled(p_organization_id) then return v_property_id; end if;
  if (p_setup_id is null and p_application_id is null) or not exists (
    select 1 from private.homeowner_lease_setups s join public.rental_applications a
      on a.id=s.source_rental_application_id and a.organization_id=s.organization_id and a.unit_id=s.unit_id
    where s.organization_id=p_organization_id and s.unit_id=p_unit_id and s.actor_user_id=auth.uid()
      and a.property_id=v_property_id and a.verified_at is not null
      and (p_setup_id is null or s.id=p_setup_id) and (p_application_id is null or a.id=p_application_id)
  ) then raise exception using errcode='P0002',message='SETUP_NOT_FOUND'; end if;
  return v_property_id;
end;
$$;
revoke all on function private.require_application_episode_scope(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create or replace function private.get_rental_listing_application_requirements(p_listing_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select l.application_requirements from public.rental_listings l where l.id=p_listing_id and private.workspace_rental_application_evidence_enabled(l.organization_id);
$$;

create function private.keep_professional_listings_contact_only()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.application_requirements is not null and not private.workspace_rental_application_evidence_enabled(new.organization_id) then
    if tg_op='INSERT' then raise exception using errcode='23514',message='RENTAL_APPLICATIONS_UNAVAILABLE'; end if;
    if new.application_requirements is distinct from old.application_requirements then
      raise exception using errcode='23514',message='RENTAL_APPLICATIONS_UNAVAILABLE';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.keep_professional_listings_contact_only() from public,anon,authenticated,service_role;
create trigger keep_professional_listings_contact_only before insert or update of application_requirements on public.rental_listings
  for each row execute function private.keep_professional_listings_contact_only();

create or replace function public.get_homeowner_lease_episode(p_organization_id uuid,p_unit_id uuid,
  p_setup_id uuid,p_application_id uuid,p_new boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_property_id uuid; v_setup private.homeowner_lease_setups%rowtype;
  v_options jsonb; v_currency text; v_day text; v_possession_status text; v_previous_setups jsonb;
begin
  v_property_id:=private.require_application_episode_scope(p_organization_id,p_unit_id,p_setup_id,p_application_id);
  if (p_setup_id is not null)::integer + (p_application_id is not null)::integer + coalesce(p_new,false)::integer > 1 then
    raise exception using errcode='22023',message='INVALID_SETUP_SELECTOR';
  end if;
  select * into v_setup from private.homeowner_lease_setups
    where organization_id=p_organization_id and unit_id=p_unit_id and actor_user_id=auth.uid()
      and (p_setup_id is null or id=p_setup_id)
      and (p_application_id is null or source_rental_application_id=p_application_id)
      and (not coalesce(p_new,false) or status='draft')
    order by (status='draft') desc,updated_at desc,id limit 1;
  if not found and (p_setup_id is not null or p_application_id is not null) then
    raise exception using errcode='P0002',message='SETUP_NOT_FOUND';
  end if;
  select t.status::text into v_possession_status from public.tenancies t
    where t.organization_id=p_organization_id and t.id=(v_setup.result->>'tenancyId')::uuid;
  select coalesce(jsonb_agg(history.item order by history.updated_at desc,history.id),'[]'::jsonb)
    into v_previous_setups
    from (
      select s.updated_at,s.id,jsonb_build_object('setupId',s.id,'householdName',s.draft->>'householdName',
        'startDate',s.draft->>'startDate','possessionStatus',t.status) as item
      from private.homeowner_lease_setups s
      join public.tenancies t on t.organization_id=s.organization_id and t.id=(s.result->>'tenancyId')::uuid
      where s.organization_id=p_organization_id and s.unit_id=p_unit_id and s.actor_user_id=auth.uid()
        and s.status='activated' and s.id is distinct from v_setup.id
      order by s.updated_at desc,s.id limit 25
    ) history;
  select b.functional_currency_code,(now() at time zone p.time_zone)::date::text into v_currency,v_day
    from public.properties p join public.accounting_books b on b.id=p.accounting_book_id
    where p.id=v_property_id and p.organization_id=p_organization_id;
  select coalesce(jsonb_agg(x.item order by x.pinned desc nulls last,x.created_at desc,x.id desc),'[]'::jsonb) into v_options from (
    select d.created_at,d.id,(dv.id=nullif(v_setup.draft->>'documentVersionId','')::uuid) as pinned,jsonb_build_object('documentId',d.id,'versionId',dv.id,'filename',dv.original_filename,
      'title',d.title,'status',dv.upload_status,'scanState',(select sj.status from private.document_scan_jobs sj
      where sj.document_version_id=dv.id order by sj.created_at desc limit 1)) as item
    from public.documents d
    join lateral (select * from public.document_versions v where v.document_id=d.id and v.organization_id=d.organization_id
      order by v.version_number desc limit 1) dv on true
    where d.organization_id=p_organization_id and d.property_id=v_property_id
      and (d.unit_id is null or d.unit_id=p_unit_id) and d.document_type in ('lease','signed_lease') and d.status='active'
      and (d.tenancy_id is null or d.tenancy_id=(v_setup.result->>'tenancyId')::uuid)
      and (private.workspace_rental_application_evidence_enabled(p_organization_id) or exists (
        select 1 from private.rental_agreement_application_links l
        join private.rental_agreements a on a.organization_id=l.organization_id and a.id=l.agreement_id
        join private.rental_agreement_filings f on f.organization_id=a.organization_id and f.agreement_id=a.id
        where l.organization_id=p_organization_id and l.setup_id=v_setup.id and l.application_id=v_setup.source_rental_application_id
          and a.status='executed' and a.source_version_id=dv.id and f.document_id=d.id
      ))
    order by pinned desc nulls last,d.created_at desc,d.id desc limit 100
  ) x;
  return jsonb_build_object('setupId',v_setup.id,'revision',coalesce(v_setup.revision,0),'draft',v_setup.draft,
    'status',coalesce(v_setup.status,'draft'),'result',v_setup.result,'documents',v_options,
    'currency',v_currency,'localDate',v_day,'propertyId',v_property_id,'possessionStatus',v_possession_status,
    'previousSetups',v_previous_setups,'sourceApplicationId',v_setup.source_rental_application_id);
end;
$$;

create or replace function public.save_homeowner_lease_episode(p_organization_id uuid,p_unit_id uuid,p_setup_id uuid,
  p_expected_revision integer,p_draft jsonb,p_operation_key uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_property_id uuid; v_setup private.homeowner_lease_setups%rowtype;
  v_hash text; v_id uuid:=coalesce(p_setup_id,p_operation_key); v_revision integer; v_correlation uuid:=gen_random_uuid(); v_field text; v_member jsonb;
begin
  v_property_id:=private.require_application_episode_scope(p_organization_id,p_unit_id,p_setup_id,null);
  if p_operation_key is null or p_expected_revision is null or p_expected_revision<0
    or jsonb_typeof(p_draft) is distinct from 'object' or pg_column_size(p_draft)>32768 then
    raise exception using errcode='22023',message='INVALID_SETUP_DRAFT';
  end if;
  if exists(select 1 from jsonb_object_keys(p_draft) k where k not in
    ('householdName','members','startDate','endDate','rentAmount','rentFrequency','openingBalance',
     'firstChargeDueDate','occupancy','documentVersionId','upload')) then
    raise exception using errcode='22023',message='INVALID_SETUP_DRAFT';
  end if;
  foreach v_field in array array['householdName','startDate','endDate','rentAmount','openingBalance','firstChargeDueDate','documentVersionId'] loop
    if jsonb_typeof(p_draft->v_field) is distinct from 'string' or length(p_draft->>v_field)>160 then
      raise exception using errcode='22023',message='INVALID_SETUP_DRAFT';
    end if;
  end loop;
  if length(p_draft->>'startDate')>10 or length(p_draft->>'endDate')>10 or length(p_draft->>'firstChargeDueDate')>10
    or length(p_draft->>'rentAmount')>18 or length(p_draft->>'openingBalance')>19
    or ((p_draft->>'documentVersionId')<>'' and (p_draft->>'documentVersionId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    or coalesce(p_draft->>'occupancy','') not in ('existing','future')
    or coalesce(p_draft->>'rentFrequency','') not in ('weekly','biweekly','monthly','quarterly','semiannual','annual')
    or jsonb_typeof(p_draft->'members') is distinct from 'array' then
    raise exception using errcode='22023',message='INVALID_SETUP_DRAFT';
  end if;
  if jsonb_array_length(p_draft->'members') not between 1 and 12 then
    raise exception using errcode='22023',message='INVALID_SETUP_DRAFT';
  end if;
  for v_member in select value from jsonb_array_elements(p_draft->'members') loop
    if jsonb_typeof(v_member) is distinct from 'object' then raise exception using errcode='22023',message='INVALID_SETUP_DRAFT'; end if;
    if exists(select 1 from jsonb_object_keys(v_member) k where k not in ('firstName','lastName','email','phoneE164','primaryContact','financiallyResponsible'))
      or jsonb_typeof(v_member->'firstName') is distinct from 'string' or length(v_member->>'firstName')>100
      or jsonb_typeof(v_member->'lastName') is distinct from 'string' or length(v_member->>'lastName')>100
      or jsonb_typeof(v_member->'email') is distinct from 'string' or length(v_member->>'email')>254
      or jsonb_typeof(v_member->'phoneE164') is distinct from 'string' or length(v_member->>'phoneE164')>20
      or jsonb_typeof(v_member->'primaryContact') is distinct from 'boolean'
      or jsonb_typeof(v_member->'financiallyResponsible') is distinct from 'boolean' then
      raise exception using errcode='22023',message='INVALID_SETUP_DRAFT';
    end if;
  end loop;
  if jsonb_typeof(p_draft->'upload') is distinct from 'null' then
    if jsonb_typeof(p_draft->'upload') is distinct from 'object' then raise exception using errcode='22023',message='INVALID_SETUP_DRAFT'; end if;
    v_member:=p_draft->'upload';
    if exists(select 1 from jsonb_object_keys(v_member) k where k not in ('grantId','checksum','filename','finalizeKey'))
      or jsonb_typeof(v_member->'grantId') is distinct from 'string'
      or jsonb_typeof(v_member->'finalizeKey') is distinct from 'string'
      or jsonb_typeof(v_member->'checksum') is distinct from 'string'
      or coalesce(v_member->>'grantId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(v_member->>'finalizeKey','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(v_member->>'checksum','') !~ '^[a-f0-9]{64}$'
      or jsonb_typeof(v_member->'filename') is distinct from 'string' or length(v_member->>'filename')>255 then
      raise exception using errcode='22023',message='INVALID_SETUP_DRAFT';
    end if;
  end if;
  -- Unit first everywhere: two independent operators may draft but cannot activate it twice.
  perform 1 from public.units where id=p_unit_id and organization_id=p_organization_id for update;
  select * into v_setup from private.homeowner_lease_setups
    where id=v_id and organization_id=p_organization_id and unit_id=p_unit_id and actor_user_id=auth.uid() for update;
  if not found and p_setup_id is not null then
    raise exception using errcode='P0002',message='SETUP_NOT_FOUND';
  end if;
  if v_setup.id is null and exists (
    select 1 from private.homeowner_lease_setups
    where organization_id=p_organization_id and unit_id=p_unit_id and actor_user_id=auth.uid() and status='draft'
  ) then
    raise exception using errcode='23505',message='SETUP_DRAFT_ALREADY_EXISTS';
  end if;
  v_hash:=encode(sha256(convert_to(jsonb_build_object('revision',p_expected_revision,'draft',p_draft)::text,'UTF8')),'hex');
  if v_setup.last_save_key=p_operation_key then
    if v_setup.last_save_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    return public.get_homeowner_lease_episode(p_organization_id,p_unit_id,v_id,null,false);
  end if;
  if v_setup.status='activated' then raise exception using errcode='23505',message='SETUP_ALREADY_ACTIVATED'; end if;
  if coalesce(v_setup.revision,0)<>p_expected_revision then
    raise exception using errcode='23505',message='SETUP_REVISION_CONFLICT';
  end if;
  v_revision:=p_expected_revision+1;
  if v_setup.id is null then
    insert into private.homeowner_lease_setups(id,organization_id,unit_id,actor_user_id,revision,draft,last_save_key,last_save_hash)
      values(v_id,p_organization_id,p_unit_id,auth.uid(),v_revision,p_draft,p_operation_key,v_hash);
  else
    update private.homeowner_lease_setups set revision=v_revision,draft=p_draft,last_save_key=p_operation_key,
      last_save_hash=v_hash,updated_at=now() where id=v_id;
  end if;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,auth.uid(),'user','homeowner_lease.draft_saved','homeowner_lease_setup',v_id,v_correlation,
      jsonb_build_object('unitId',p_unit_id,'revision',v_revision));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(p_organization_id,'homeowner_lease.draft_saved','homeowner_lease_setup',v_id,v_correlation,
      jsonb_build_object('setupId',v_id,'revision',v_revision));
  return public.get_homeowner_lease_episode(p_organization_id,p_unit_id,v_id,null,false);
end;
$$;

create or replace function public.activate_homeowner_lease_episode(p_organization_id uuid,p_unit_id uuid,p_setup_id uuid,
  p_expected_revision integer,p_opening_confirmed boolean,p_agreement_confirmed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_property_id uuid; v_setup private.homeowner_lease_setups%rowtype; v_draft jsonb;
  v_property public.properties%rowtype; v_document public.documents%rowtype;
  v_version public.document_versions%rowtype; v_version_id uuid; v_document_id uuid;
  v_day date; v_start date; v_end date; v_due date; v_rent bigint; v_opening bigint;
  v_currency text; v_result jsonb; v_people jsonb; v_key text; v_corr uuid:=gen_random_uuid();
  v_member jsonb;
begin
  v_property_id:=private.require_application_episode_scope(p_organization_id,p_unit_id,p_setup_id,null);
  if p_expected_revision is null or p_expected_revision<1 or p_opening_confirmed is distinct from true
    or p_agreement_confirmed is distinct from true then
    raise exception using errcode='22023',message='SETUP_CONFIRMATION_REQUIRED';
  end if;
  perform 1 from public.units where id=p_unit_id and organization_id=p_organization_id for update;
  select * into v_setup from private.homeowner_lease_setups where id=p_setup_id and organization_id=p_organization_id
    and unit_id=p_unit_id and actor_user_id=auth.uid() for update;
  if not found then raise exception using errcode='P0002',message='SETUP_NOT_FOUND'; end if;
  if v_setup.revision<>p_expected_revision then raise exception using errcode='23505',message='SETUP_REVISION_CONFLICT'; end if;
  -- Receipt precedes time/document side effects: a later replay must never create another tenancy.
  if v_setup.status='activated' then return v_setup.result; end if;
  v_draft:=v_setup.draft;
  if jsonb_typeof(v_draft->'upload') is distinct from 'null'
    or jsonb_typeof(v_draft->'members') is distinct from 'array'
    or coalesce(v_draft->>'occupancy','') not in ('existing','future')
    or coalesce(v_draft->>'rentFrequency','') not in ('weekly','biweekly','monthly','quarterly','semiannual','annual') then
    raise exception using errcode='22023',message='INVALID_SIGNED_RENTAL';
  end if;
  if jsonb_array_length(v_draft->'members') not between 1 and 12 then
    raise exception using errcode='22023',message='INVALID_SIGNED_RENTAL';
  end if;
  for v_member in select value from jsonb_array_elements(v_draft->'members') loop
    if jsonb_typeof(v_member) is distinct from 'object'
      or jsonb_typeof(v_member->'primaryContact') is distinct from 'boolean'
      or jsonb_typeof(v_member->'financiallyResponsible') is distinct from 'boolean'
      or ((v_member->>'primaryContact')::boolean and trim(coalesce(v_member->>'email','')) !~* '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then
      raise exception using errcode='22023',message='INVALID_SIGNED_RENTAL';
    end if;
  end loop;
  if coalesce(v_draft->>'rentAmount','') !~ '^[0-9]{1,14}([.][0-9]{1,2})?$'
    or coalesce(v_draft->>'openingBalance','') !~ '^-?[0-9]{1,14}([.][0-9]{1,2})?$' then
    raise exception using errcode='22023',message='INVALID_RENTAL_AMOUNT';
  end if;
  if (v_draft->>'rentAmount')::numeric*100>9007199254740991
    or abs((v_draft->>'openingBalance')::numeric*100)>9007199254740991 then
    raise exception using errcode='22003',message='RENTAL_AMOUNT_OUT_OF_RANGE';
  end if;
  v_rent:=((v_draft->>'rentAmount')::numeric*100)::bigint;
  v_opening:=((v_draft->>'openingBalance')::numeric*100)::bigint;
  if v_opening<>0 and not private.has_property_access(v_property_id,'finance.manage') then
    raise exception using errcode='42501',message='FINANCE_PERMISSION_REQUIRED';
  end if;
  if coalesce(v_draft->>'startDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(v_draft->>'firstChargeDueDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or (coalesce(v_draft->>'endDate','')<>'' and (v_draft->>'endDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') then
    raise exception using errcode='22007',message='INVALID_RENTAL_DATES';
  end if;
  begin
    v_start:=(v_draft->>'startDate')::date; v_end:=nullif(v_draft->>'endDate','')::date;
    v_due:=(v_draft->>'firstChargeDueDate')::date; v_version_id:=(v_draft->>'documentVersionId')::uuid;
  exception when others then raise exception using errcode='22007',message='INVALID_RENTAL_DATES_OR_DOCUMENT'; end;
  select * into v_property from public.properties where id=v_property_id and organization_id=p_organization_id;
  v_day:=(now() at time zone v_property.time_zone)::date;
  if v_due<v_day or v_due<v_start or (v_end is not null and (v_end<v_due or v_end<v_start)) then
    raise exception using errcode='22023',message='FIRST_CHARGE_CUTOVER_INVALID';
  end if;
  if (v_draft->>'occupancy'='existing' and v_start>v_day)
    or (v_draft->>'occupancy'='future' and v_start<=v_day) then
    raise exception using errcode='22023',message='OCCUPANCY_DATE_MISMATCH';
  end if;
  if not private.workspace_rental_application_evidence_enabled(p_organization_id) and not exists (
    select 1 from private.rental_agreement_application_links l
    join private.rental_agreements a on a.organization_id=l.organization_id and a.id=l.agreement_id
    join private.rental_agreement_filings f on f.organization_id=a.organization_id and f.agreement_id=a.id
    where l.organization_id=p_organization_id and l.setup_id=v_setup.id and l.application_id=v_setup.source_rental_application_id
      and a.status='executed' and a.unit_id=p_unit_id and a.source_version_id=v_version_id
      and l.approved_terms_sha256 is not null and f.tenancy_id is null
  ) then raise exception using errcode='23514',message='APPLICATION_AGREEMENT_REQUIRED'; end if;
  select document_id into v_document_id from public.document_versions
    where id=v_version_id and organization_id=p_organization_id;
  select * into v_document from public.documents where id=v_document_id
    and organization_id=p_organization_id for update;
  if not found or v_document.property_id is distinct from v_property_id
    or (v_document.unit_id is not null and v_document.unit_id<>p_unit_id)
    or v_document.status<>'active' or v_document.tenancy_id is not null
    or v_document.document_type not in ('lease','signed_lease') then
    raise exception using errcode='23514',message='SIGNED_VERSION_NOT_READY';
  end if;
  select * into v_version from public.document_versions where id=v_version_id
    and organization_id=p_organization_id and document_id=v_document_id for share;
  if not found or v_version.upload_status<>'clean' or exists(select 1 from public.document_versions
    where document_id=v_document_id and version_number>v_version.version_number) then
    raise exception using errcode='23514',message='SIGNED_VERSION_NOT_READY';
  end if;
  select functional_currency_code into v_currency from public.accounting_books where id=v_property.accounting_book_id;
  -- The shipped engine uses current_date. Scope it to this property's day for this transaction only.
  perform set_config('TimeZone',v_property.time_zone,true);
  v_key:='HRL:'||v_setup.id::text||':'||v_setup.revision::text;
  v_result:=public.activate_existing_lease(p_organization_id,v_property_id,p_unit_id,
    jsonb_build_object('displayName',v_draft->>'householdName','members',v_draft->'members'),
    jsonb_build_object('source','operator_supplied','startDate',v_start,'endDate',v_end,
      'rentAmountMinor',v_rent,'currencyCode',v_currency,'rentFrequency',v_draft->>'rentFrequency',
      'signedDocumentId',v_document_id),v_opening,v_due,v_key);
  update public.leases set signed_document_version_id=v_version_id
    where id=(v_result->>'leaseId')::uuid and organization_id=p_organization_id;
  select jsonb_agg(jsonb_build_object('personId',p.id,'name',concat_ws(' ',p.first_name,p.last_name),
    'email',p.email) order by hm.is_primary_contact desc,p.id) into v_people
    from public.household_members hm join public.people p on p.id=hm.person_id and p.organization_id=hm.organization_id
    where hm.organization_id=p_organization_id and hm.household_id=(v_result->>'householdId')::uuid;
  v_result:=v_result||jsonb_build_object('possessionStatus',(select t.status from public.tenancies t
    where t.organization_id=p_organization_id and t.id=(v_result->>'tenancyId')::uuid),'people',v_people,'documentVersionId',v_version_id,
    'firstChargeDueDate',v_due,'openingBalanceMinor',v_opening,'currency',v_currency);
  update private.homeowner_lease_setups set status='activated',activated_revision=revision,result=v_result,updated_at=now()
    where id=v_setup.id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,auth.uid(),'user','homeowner_lease.activated','homeowner_lease_setup',v_setup.id,v_corr,
      jsonb_build_object('revision',v_setup.revision,'tenancyId',v_result->>'tenancyId','documentVersionId',v_version_id,
        'firstChargeDueDate',v_due,'openingPositionConfirmed',true,'signedAgreementConfirmed',true));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(p_organization_id,'homeowner_lease.activated','homeowner_lease_setup',v_setup.id,v_corr,
      jsonb_build_object('setupId',v_setup.id,'tenancyId',v_result->>'tenancyId'));
  return v_result;
end;
$$;

create or replace function public.prepare_rental_application_lease(
  p_organization_id uuid, p_application_id uuid, p_expected_version integer, p_operation_key uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid(); v_app public.rental_applications%rowtype;
  v_setup private.homeowner_lease_setups%rowtype; v_property_id uuid; v_unit_id uuid;
  v_actor_scope text; v_hash text; v_previous private.idempotency_records%rowtype;
  v_draft jsonb; v_rent_text text; v_setup_id uuid; v_corr uuid:=gen_random_uuid(); v_response jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_expected_version is null or p_expected_version<1 or p_operation_key is null then
    raise exception using errcode='22023',message='INVALID_APPLICATION_PREPARATION';
  end if;
  select unit_id into v_unit_id from public.rental_applications a
    where a.id=p_application_id and a.organization_id=p_organization_id;
  if not found then raise exception using errcode='P0002',message='APPLICATION_NOT_FOUND'; end if;
  perform 1 from public.units u where u.id=v_unit_id and u.organization_id=p_organization_id for update;
  select * into v_app from public.rental_applications a
    where a.id=p_application_id and a.organization_id=p_organization_id for update;
  v_property_id:=private.require_rental_application_lease_scope(p_organization_id,v_app.unit_id);
  if v_property_id<>v_app.property_id then raise exception using errcode='42501',message='APPLICATION_SCOPE_DENIED'; end if;

  v_actor_scope:='user:'||v_actor::text;
  v_hash:=encode(sha256(convert_to(jsonb_build_object(
    'applicationId',p_application_id,'expectedVersion',p_expected_version,'operationKey',p_operation_key
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',p_organization_id,v_actor_scope,'PrepareRentalApplicationLease',p_operation_key::text
  ),0));  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_scope=v_actor_scope
    and r.route='PrepareRentalApplicationLease' and r.idempotency_key=p_operation_key::text;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;
  if v_app.version<>p_expected_version then raise exception using errcode='40001',message='APPLICATION_VERSION_CONFLICT'; end if;
  if v_app.status='lease_preparation' then
    select * into v_setup from private.homeowner_lease_setups s
      where s.source_rental_application_id=v_app.id
        and s.actor_user_id=v_actor and s.status='draft';
    if found then
      return jsonb_build_object('applicationId',v_app.id,'applicationReference',v_app.public_reference,
        'status',v_app.status,'applicationVersion',v_app.version,'setupId',v_setup.id,
        'setupRevision',v_setup.revision,'unitId',v_app.unit_id);
    end if;
    raise exception using errcode='23505',message='APPLICATION_PREPARATION_OWNED_BY_ANOTHER_ACTOR';
  end if;
  if v_app.status<>'submitted' or v_app.verified_at is null then
    raise exception using errcode='23514',message='APPLICATION_NOT_READY_FOR_LEASE';
  end if;
  if exists(select 1 from public.rental_applications x
      where x.organization_id=p_organization_id and x.unit_id=v_app.unit_id
        and x.status='lease_preparation' and x.id<>v_app.id) then
    raise exception using errcode='23505',message='ANOTHER_APPLICATION_IN_LEASE_PREPARATION';
  end if;
  select * into v_setup from private.homeowner_lease_setups s
    where s.organization_id=p_organization_id and s.actor_user_id=v_actor and s.unit_id=v_app.unit_id
      and s.status='draft' for update;
  if found then
    raise exception using errcode='23505',message='LEASE_SETUP_ALREADY_IN_PROGRESS';
  end if;

  v_rent_text:=(v_app.listing_rent_amount_minor/100)::text||'.'||
    lpad((v_app.listing_rent_amount_minor%100)::text,2,'0');
  v_draft:=jsonb_build_object(
    'householdName',concat_ws(' ',v_app.first_name,v_app.last_name)||' household',
    'members',jsonb_build_array(jsonb_build_object(
      'firstName',v_app.first_name,'lastName',v_app.last_name,'email',v_app.email::text,
      'phoneE164','','primaryContact',true,'financiallyResponsible',true
    )),
    'startDate',case when v_app.desired_move_in_on>(
      select (now() at time zone p.time_zone)::date from public.properties p
      where p.id=v_app.property_id and p.organization_id=p_organization_id
    ) then v_app.desired_move_in_on::text else '' end,
    'endDate','','rentAmount',v_rent_text,'rentFrequency','monthly','openingBalance','0.00',
    'firstChargeDueDate',case when v_app.desired_move_in_on>(
      select (now() at time zone p.time_zone)::date from public.properties p
      where p.id=v_app.property_id and p.organization_id=p_organization_id
    ) then v_app.desired_move_in_on::text else '' end,
    'occupancy','future','documentVersionId','','upload',null
  );  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at
  ) values (p_organization_id,v_actor,v_actor_scope,'PrepareRentalApplicationLease',
    p_operation_key::text,v_hash,'infinity'::timestamptz);

  insert into private.homeowner_lease_setups(
    organization_id,unit_id,actor_user_id,revision,draft,last_save_key,last_save_hash,source_rental_application_id
  ) values (p_organization_id,v_app.unit_id,v_actor,1,v_draft,p_operation_key,
    encode(sha256(convert_to(jsonb_build_object('revision',0,'draft',v_draft)::text,'UTF8')),'hex'),v_app.id
  ) returning id into v_setup_id;

  update public.rental_applications set status='lease_preparation',lease_prepared_at=now(),
    updated_at=now(),version=version+1 where id=v_app.id returning * into v_app;
  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data
  ) values (p_organization_id,v_actor,'user','rental_application.lease_prepared','rental_application',
    v_app.id,v_corr,jsonb_build_object('unitId',v_app.unit_id,'setupId',v_setup_id));
  insert into private.outbox_events(
    organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload
  ) values (p_organization_id,'rental_application.lease_prepared','rental_application',v_app.id,v_corr,
    jsonb_build_object('applicationId',v_app.id,'unitId',v_app.unit_id,'setupId',v_setup_id));
  v_response:=jsonb_build_object('applicationId',v_app.id,'applicationReference',v_app.public_reference,
    'status',v_app.status,'applicationVersion',v_app.version,'setupId',v_setup_id,
    'setupRevision',1,'unitId',v_app.unit_id);  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='rental_application',resource_id=v_app.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_scope=v_actor_scope
    and r.route='PrepareRentalApplicationLease' and r.idempotency_key=p_operation_key::text;
  return v_response;
end; $$;

create or replace function private.prevent_rental_application_tenancy_bypass()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  -- The reservation was checked in its creation transaction. A later application does not
  -- veto a separately recorded reservation when it starts possession.
  if tg_op='UPDATE' then return new; end if;
  if exists (
    select 1 from public.rental_applications a
    where a.organization_id=new.organization_id and a.unit_id=new.unit_id
      and a.status='lease_preparation'
  ) then
    raise exception using errcode='23514',message='APPLICATION_LEASE_PREPARATION_ACTIVE';
  end if;
  return new;
end; $$;

-- Unit-only imports resolve actual occupancy first; ambiguous future-only matches fail validation.
create or replace function private.import_resolve_tenancy(
  p_organization_id uuid, p_property_name text, p_address_line1 text, p_locality text,
  p_country_code text, p_unit_code text
)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  with candidates as (
  select t.id,t.status
  from public.tenancies t
  join public.properties p on p.id=t.property_id
  join public.units u on u.id=t.unit_id
  where t.organization_id=p_organization_id
    and t.status in ('scheduled','active','notice_given','move_out_in_progress')
    and lower(p.name)=lower(p_property_name)
    and lower(p.address_line1)=lower(p_address_line1)
    and lower(coalesce(p.locality,''))=lower(coalesce(p_locality,''))
    and p.country_code=p_country_code
    and lower(u.unit_code)=lower(p_unit_code)
  ), eligible as (
    select c.id from candidates c
    where c.status in ('active','notice_given','move_out_in_progress')
      or not exists(select 1 from candidates present where present.status in ('active','notice_given','move_out_in_progress'))
  )
  select min(id::text)::uuid from eligible having count(*)=1
$$;

create or replace function private.professional_rental_notice_recipient_allowed(p_org uuid,p_template text,p_payload jsonb,p_recipient uuid)
returns boolean language sql stable set search_path='' as $$
  select not exists (select 1 from public.organizations o where o.id=p_org and o.customer_path='property_manager')
    or p_template not in ('message_rental_inquiry_received','message_rental_inquiry_reply','message_rental_tour_received','message_rental_tour_reply',
      'message_rental_application_received','message_rental_application_updated','message_rental_application_withdrawn')
    or exists (
      select 1 from (
        select i.property_id,i.listing_id from public.rental_inquiries i
        where p_template in ('message_rental_inquiry_received','message_rental_inquiry_reply') and i.organization_id=p_org
          and i.unit_id::text=p_payload->>'unitId' and i.public_reference=p_payload->>'inquiryReference' and i.verified_at is not null
        union all
        select t.property_id,t.listing_id from public.rental_tour_requests t
        where p_template in ('message_rental_tour_received','message_rental_tour_reply') and t.organization_id=p_org
          and t.unit_id::text=p_payload->>'unitId' and t.public_reference=p_payload->>'tourReference' and t.verified_at is not null
        union all
        select a.property_id,a.listing_id from public.rental_applications a
        where p_template in ('message_rental_application_received','message_rental_application_updated','message_rental_application_withdrawn')
          and a.organization_id=p_org and a.unit_id::text=p_payload->>'unitId'
          and a.public_reference=p_payload->>'applicationReference' and a.verified_at is not null
      ) cases
      cross join lateral private.rental_notification_operator(p_org,cases.property_id,cases.listing_id,p_recipient) recipient
      where recipient.user_id=p_recipient
    );
$$;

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
    'rental_agreement_signing_requested','rental_agreement_signature_required','rental_agreement_renter_signed',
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
      and j.template_code in ('message_rental_inquiry_received','message_rental_inquiry_reply','message_rental_tour_received','message_rental_tour_reply',
      'message_rental_application_received','message_rental_application_updated','message_rental_application_withdrawn')
      and not private.professional_rental_notice_recipient_allowed(j.organization_id,j.template_code,j.payload,j.recipient_user_id)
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

create function public.get_rental_application_agreement_sources(p_organization_id uuid,p_application_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_setup private.homeowner_lease_setups%rowtype;
  v_unit public.units%rowtype;
  v_property public.properties%rowtype;
begin
  perform private.enter_organization_context(p_organization_id);
  v_setup:=private.require_application_signing_setup(p_organization_id,p_application_id);
  select u.* into strict v_unit from public.units u where u.organization_id=p_organization_id and u.id=v_setup.unit_id;
  select p.* into strict v_property from public.properties p where p.organization_id=p_organization_id and p.id=v_unit.property_id;
  return jsonb_build_object(
    'unit',jsonb_build_object('id',v_unit.id,'code',v_unit.unit_code,'propertyId',v_property.id,'property',v_property.name),
    'documents',coalesce((
      select jsonb_agg(jsonb_build_object('id',v.id,'propertyId',d.property_id,'unitId',d.unit_id,'title',d.title,
        'version',v.version_number,'filename',v.original_filename) order by d.title,d.id)
      from public.documents d
      cross join lateral (
        select x.* from public.document_versions x where x.organization_id=d.organization_id and x.document_id=d.id
        order by x.version_number desc limit 1
      ) v
      where d.organization_id=p_organization_id and d.property_id=v_property.id
        and (d.unit_id is null or d.unit_id=v_unit.id) and d.document_type='rental_agreement_source'
        and d.status='active' and d.tenancy_id is null and v.upload_status='clean'
        and v.storage_bucket='private-documents' and v.mime_type='application/pdf'
    ),'[]'::jsonb)
  );
end;
$$;
revoke all on function public.get_rental_application_agreement_sources(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_rental_application_agreement_sources(uuid,uuid) to authenticated;

commit;
