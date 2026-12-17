begin;

-- Keep self-managing property authority and require a live accountable owner
-- for professional publication while staff use their existing prospect scopes.
create function private.can_manage_workspace_rental_listing(p_organization_id uuid,p_property_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from public.organizations o
    where o.id=p_organization_id and (
      o.customer_path='self_managing' or (o.customer_path='property_manager' and exists (
        select 1 from public.organization_memberships m
        join public.profiles p on p.user_id=m.user_id and p.status='active'
        join auth.users u on u.id=m.user_id and u.email_confirmed_at is not null
        where m.organization_id=o.id and m.user_id=auth.uid() and m.role_code='org_owner'
          and m.status='active' and m.starts_at<=statement_timestamp()
          and (m.ends_at is null or m.ends_at>statement_timestamp())
      ))
    )
  ) and private.has_property_access(p_property_id,'property.manage');
$$;
revoke all on function private.can_manage_workspace_rental_listing(uuid,uuid) from public,anon,authenticated,service_role;

create function private.workspace_rental_listing_public(p_organization_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from public.organizations o where o.id=p_organization_id
      and (o.customer_path='self_managing' or (o.customer_path='property_manager' and o.status in ('trial','active')))
  );
$$;
revoke all on function private.workspace_rental_listing_public(uuid) from public,anon,authenticated,service_role;

create function private.workspace_rental_applications_enabled(p_organization_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from public.organizations o where o.id=p_organization_id and o.customer_path='self_managing');
$$;
revoke all on function private.workspace_rental_applications_enabled(uuid) from public,anon,authenticated,service_role;

create or replace function public.save_rental_listing(
  p_organization_id uuid,
  p_unit_id uuid,
  p_expected_version integer,
  p_details jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_unit public.units%rowtype;
  v_property public.properties%rowtype;
  v_book public.accounting_books%rowtype;
  v_listing public.rental_listings%rowtype;
  v_existing boolean := false;
  v_photo jsonb;
  v_photo_ids uuid[] := '{}'::uuid[];
  v_photo_id uuid;
  v_sort smallint := 0;
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_corr uuid := gen_random_uuid();
  v_response jsonb;
  v_requirements jsonb;
  v_requirements_snapshot jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_organization_id is null or p_unit_id is null then raise exception using errcode='22023',message='LISTING_SCOPE_REQUIRED'; end if;
  if p_expected_version is null or p_expected_version < 0 then raise exception using errcode='22023',message='INVALID_EXPECTED_VERSION'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if jsonb_typeof(p_details) is distinct from 'object' or pg_column_size(p_details)>16384 then
    raise exception using errcode='22023',message='INVALID_LISTING_DETAILS';
  end if;
  if exists(select 1 from jsonb_object_keys(p_details) k where k not in
    ('title','summary','rentAmountMinor','availableOn','leaseTermText','petsText','utilitiesText','parkingText','visibility','photos','applicationRequirements')) then
    raise exception using errcode='22023',message='INVALID_LISTING_DETAILS';
  end if;
  if jsonb_typeof(p_details->'title') is distinct from 'string'
    or length(trim(p_details->>'title')) not between 1 and 160
    or jsonb_typeof(p_details->'summary') is distinct from 'string'
    or length(p_details->>'summary')>3000
    or jsonb_typeof(p_details->'rentAmountMinor') is distinct from 'number'
    or (p_details->>'rentAmountMinor') !~ '^[0-9]+$'
    or (p_details->>'rentAmountMinor')::numeric>9007199254740991
    or coalesce(p_details->>'availableOn','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(p_details->>'visibility','')<>'unlisted'
    or jsonb_typeof(p_details->'photos') is distinct from 'array'
    or jsonb_array_length(p_details->'photos')>20 then
    raise exception using errcode='22023',message='INVALID_LISTING_DETAILS';
  end if;
  if p_details ? 'applicationRequirements' and p_details->'applicationRequirements'<>'null'::jsonb then
    v_requirements:=private.normalize_rental_listing_application_requirements(p_details->'applicationRequirements');
  end if;
  if length(coalesce(p_details->>'leaseTermText',''))>500
    or length(coalesce(p_details->>'petsText',''))>500
    or length(coalesce(p_details->>'utilitiesText',''))>1000
    or length(coalesce(p_details->>'parkingText',''))>1000 then
    raise exception using errcode='22023',message='LISTING_TEXT_TOO_LONG';
  end if;
  begin
    perform (p_details->>'availableOn')::date;
  exception when others then
    raise exception using errcode='22007',message='INVALID_AVAILABLE_DATE';
  end;

  select u.* into v_unit from public.units u
  where u.id=p_unit_id and u.organization_id=p_organization_id and u.archived_at is null and u.operational_status='active'
  for update;
  if not found then raise exception using errcode='P0002',message='UNIT_NOT_FOUND'; end if;
  select p.* into v_property from public.properties p
  where p.id=v_unit.property_id and p.organization_id=p_organization_id and p.archived_at is null and p.status<>'archived';
  if not found then raise exception using errcode='P0002',message='PROPERTY_NOT_FOUND'; end if;
  if not private.has_property_access(v_property.id,'property.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  if not private.can_manage_workspace_rental_listing(p_organization_id,v_property.id) then
    raise exception using errcode='42501',message='RENTAL_LISTING_AUTHORITY_REQUIRED';
  end if;
  if v_requirements is not null and not private.workspace_rental_applications_enabled(p_organization_id) then
    raise exception using errcode='23514',message='RENTAL_APPLICATIONS_UNAVAILABLE';
  end if;
  select b.* into v_book from public.accounting_books b
  where b.id=v_property.accounting_book_id and b.organization_id=p_organization_id and b.status='open';
  if not found then raise exception using errcode='23514',message='ACCOUNTING_BOOK_NOT_OPEN'; end if;

  -- Re-authorize above, then short-circuit an exact successful retry BEFORE guards whose result
  -- changed because that successful call incremented the listing version.
  v_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'unitId',p_unit_id,'expectedVersion',p_expected_version,'details',p_details
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor
    and r.route='SaveRentalListing' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select * into v_listing from public.rental_listings l
  where l.organization_id=p_organization_id and l.unit_id=p_unit_id and l.status<>'closed' for update;
  v_existing := found;
  if not v_existing and p_expected_version<>0 then
    if exists(
      select 1 from public.rental_listings l
      where l.organization_id=p_organization_id and l.unit_id=p_unit_id
        and l.status='closed' and l.version=p_expected_version
    ) then
      raise exception using errcode='23514',message='LISTING_CLOSED';
    end if;
    raise exception using errcode='40001',message='LISTING_VERSION_CONFLICT';
  end if;
  if v_existing and v_listing.version<>p_expected_version then
    raise exception using errcode='40001',message='LISTING_VERSION_CONFLICT';
  end if;

  v_requirements_snapshot:=v_listing.application_requirements;
  if p_details ? 'applicationRequirements' then
    if v_requirements is null then
      v_requirements_snapshot:=null;
    elsif (v_requirements_snapshot-'requirementsVersion') is distinct from v_requirements then
      v_requirements_snapshot:=v_requirements||jsonb_build_object('requirementsVersion',gen_random_uuid());
    end if;
  end if;

  for v_photo in select value from jsonb_array_elements(p_details->'photos') loop
    if jsonb_typeof(v_photo) is distinct from 'object'
      or exists(select 1 from jsonb_object_keys(v_photo) k where k not in ('documentVersionId','altText'))
      or coalesce(v_photo->>'documentVersionId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or length(coalesce(v_photo->>'altText',''))>240 then
      raise exception using errcode='22023',message='INVALID_LISTING_PHOTO';
    end if;
    v_photo_id := (v_photo->>'documentVersionId')::uuid;
    if v_photo_id=any(v_photo_ids) then raise exception using errcode='23505',message='DUPLICATE_LISTING_PHOTO'; end if;
    v_photo_ids := array_append(v_photo_ids,v_photo_id);
    if not exists(
      select 1 from public.document_versions dv
      join public.documents d on d.id=dv.document_id and d.organization_id=dv.organization_id
      where dv.id=v_photo_id and dv.organization_id=p_organization_id and dv.upload_status='clean'
        and d.organization_id=p_organization_id and d.property_id=v_property.id and d.unit_id=p_unit_id
        and d.document_type='rental_listing_photo' and d.status='active' and d.tenancy_id is null
    ) then raise exception using errcode='23514',message='LISTING_PHOTO_NOT_READY'; end if;
  end loop;

  insert into private.idempotency_records(
    organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at
  ) values (
    p_organization_id,v_actor,'SaveRentalListing',p_idempotency_key,v_hash,'infinity'::timestamptz
  );

  if v_existing then
    update public.rental_listings set
      title=trim(p_details->>'title'),
      summary=p_details->>'summary',
      rent_amount_minor=(p_details->>'rentAmountMinor')::bigint,
      currency_code=v_book.functional_currency_code,
      available_on=(p_details->>'availableOn')::date,
      unit_type=v_unit.unit_type,
      bedrooms=v_unit.bedrooms,
      bathrooms=v_unit.bathrooms,
      locality=v_property.locality,
      subdivision_code=v_property.subdivision_code,
      country_code=v_property.country_code,
      lease_term_text=coalesce(p_details->>'leaseTermText',''),
      pets_text=coalesce(p_details->>'petsText',''),
      utilities_text=coalesce(p_details->>'utilitiesText',''),
      parking_text=coalesce(p_details->>'parkingText',''),
      application_requirements=v_requirements_snapshot,
      visibility='unlisted',
      status='draft',
      closed_at=null,
      version=version+1,
      updated_at=now(),
      updated_by=v_actor
    where id=v_listing.id
    returning * into v_listing;
    delete from public.rental_listing_photos where listing_id=v_listing.id;
  else
    insert into public.rental_listings(
      organization_id,property_id,unit_id,title,summary,rent_amount_minor,currency_code,available_on,
      unit_type,bedrooms,bathrooms,locality,subdivision_code,country_code,
      lease_term_text,pets_text,utilities_text,parking_text,application_requirements,visibility,created_by,updated_by
    ) values (
      p_organization_id,v_property.id,p_unit_id,trim(p_details->>'title'),p_details->>'summary',
      (p_details->>'rentAmountMinor')::bigint,v_book.functional_currency_code,(p_details->>'availableOn')::date,
      v_unit.unit_type,v_unit.bedrooms,v_unit.bathrooms,v_property.locality,v_property.subdivision_code,v_property.country_code,
      coalesce(p_details->>'leaseTermText',''),coalesce(p_details->>'petsText',''),
      coalesce(p_details->>'utilitiesText',''),coalesce(p_details->>'parkingText',''),v_requirements_snapshot,'unlisted',v_actor,v_actor
    ) returning * into v_listing;
  end if;

  v_sort := 0;
  for v_photo in select value from jsonb_array_elements(p_details->'photos') loop
    insert into public.rental_listing_photos(
      organization_id,listing_id,document_version_id,sort_order,alt_text
    ) values (
      p_organization_id,v_listing.id,(v_photo->>'documentVersionId')::uuid,v_sort,coalesce(v_photo->>'altText','')
    );
    v_sort := v_sort + 1;
  end loop;

  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data
  ) values (
    p_organization_id,v_actor,'user','rental_listing.saved','rental_listing',v_listing.id,v_corr,
    jsonb_build_object('unitId',p_unit_id,'status',v_listing.status,'visibility',v_listing.visibility,
      'version',v_listing.version,'photoCount',cardinality(v_photo_ids),
      'applicationRequirements',v_listing.application_requirements)
  );
  insert into private.outbox_events(
    organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload
  ) values (
    p_organization_id,'rental_listing.saved','rental_listing',v_listing.id,v_corr,
    jsonb_build_object('listingId',v_listing.id,'unitId',p_unit_id,'version',v_listing.version)
  );

  v_response := jsonb_build_object(
    'listingId',v_listing.id,'publicId',v_listing.public_id,'unitId',v_listing.unit_id,
    'status',v_listing.status,'visibility',v_listing.visibility,'version',v_listing.version,
    'photoCount',cardinality(v_photo_ids),
    'applicationRequirements',v_listing.application_requirements
  );
  update private.idempotency_records r set
    state='completed',response_status=200,response_body=v_response,
    resource_type='rental_listing',resource_id=v_listing.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor
    and r.route='SaveRentalListing' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;

create or replace function public.set_rental_listing_status(
  p_organization_id uuid,
  p_listing_id uuid,
  p_expected_version integer,
  p_status text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_listing public.rental_listings%rowtype;
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_corr uuid := gen_random_uuid();
  v_response jsonb;
  v_photo_count integer;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_status not in ('published','paused','closed') then raise exception using errcode='22023',message='INVALID_LISTING_STATUS'; end if;
  if p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='INVALID_EXPECTED_VERSION'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;

  -- Reservation writes and listing edits already lock the unit first.
  perform 1 from public.units u join public.rental_listings l
    on l.organization_id=u.organization_id and l.unit_id=u.id and l.property_id=u.property_id
  where l.id=p_listing_id and l.organization_id=p_organization_id
    and private.has_property_access(l.property_id,'property.manage')
  for no key update of u;

  select * into v_listing from public.rental_listings l
  where l.id=p_listing_id and l.organization_id=p_organization_id for update;
  if not found then raise exception using errcode='P0002',message='LISTING_NOT_FOUND'; end if;
  if not private.has_property_access(v_listing.property_id,'property.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  if not private.can_manage_workspace_rental_listing(p_organization_id,v_listing.property_id) then
    raise exception using errcode='42501',message='RENTAL_LISTING_AUTHORITY_REQUIRED';
  end if;
  v_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'listingId',p_listing_id,
    'expectedVersion',p_expected_version,'status',p_status
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor
    and r.route='SetRentalListingStatus' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if v_listing.version<>p_expected_version then raise exception using errcode='40001',message='LISTING_VERSION_CONFLICT'; end if;
  if v_listing.status='closed' then raise exception using errcode='23514',message='LISTING_CLOSED'; end if;

  if p_status='published' then
    if not private.workspace_rental_listing_public(p_organization_id) then
      raise exception using errcode='23514',message='RENTAL_LISTING_PUBLIC_UNAVAILABLE';
    end if;
    if v_listing.visibility<>'unlisted' then raise exception using errcode='23514',message='DISCOVERY_NOT_ENABLED'; end if;
    if length(trim(v_listing.summary))<20 then raise exception using errcode='23514',message='LISTING_SUMMARY_REQUIRED'; end if;
    select count(*)::integer into v_photo_count
    from public.rental_listing_photos lp
    join public.document_versions dv on dv.id=lp.document_version_id and dv.organization_id=lp.organization_id
    join public.documents d on d.id=dv.document_id and d.organization_id=dv.organization_id
    where lp.listing_id=v_listing.id and lp.organization_id=p_organization_id
      and dv.upload_status='clean'
      and d.document_type='rental_listing_photo' and d.status='active'
      and d.property_id=v_listing.property_id and d.unit_id=v_listing.unit_id;
    if v_photo_count<1 then raise exception using errcode='23514',message='LISTING_PHOTO_REQUIRED'; end if;
    if v_listing.status not in ('draft','paused') then raise exception using errcode='23514',message='LISTING_STATUS_TRANSITION_INVALID'; end if;
    if not private.rental_listing_date_available(v_listing.organization_id,v_listing.property_id,v_listing.unit_id,v_listing.available_on) then
      raise exception using errcode='23514',message='LISTING_AVAILABILITY_CONFLICT';
    end if;
  elsif p_status='paused' and v_listing.status<>'published' then
    raise exception using errcode='23514',message='LISTING_STATUS_TRANSITION_INVALID';
  end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at
  ) values (
    p_organization_id,v_actor,'SetRentalListingStatus',p_idempotency_key,v_hash,'infinity'::timestamptz
  );

  update public.rental_listings set
    status=p_status,
    published_at=case when p_status='published' then coalesce(published_at,now()) else published_at end,
    closed_at=case when p_status='closed' then now() else null end,
    version=version+1,
    updated_at=now(),
    updated_by=v_actor
  where id=v_listing.id
  returning * into v_listing;

  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data
  ) values (
    p_organization_id,v_actor,'user','rental_listing.status_changed','rental_listing',v_listing.id,v_corr,
    jsonb_build_object('status',v_listing.status,'visibility',v_listing.visibility,'version',v_listing.version)
  );
  insert into private.outbox_events(
    organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload
  ) values (
    p_organization_id,'rental_listing.status_changed','rental_listing',v_listing.id,v_corr,
    jsonb_build_object('listingId',v_listing.id,'status',v_listing.status,'version',v_listing.version)
  );

  v_response := jsonb_build_object(
    'listingId',v_listing.id,'publicId',v_listing.public_id,'status',v_listing.status,
    'visibility',v_listing.visibility,'version',v_listing.version
  );
  update private.idempotency_records r set
    state='completed',response_status=200,response_body=v_response,
    resource_type='rental_listing',resource_id=v_listing.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor
    and r.route='SetRentalListingStatus' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;

create or replace function public.set_rental_listing_visibility(
  p_organization_id uuid,
  p_listing_id uuid,
  p_expected_version integer,
  p_visibility text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_listing public.rental_listings%rowtype;
  v_actor_scope text;
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_corr uuid := gen_random_uuid();
  v_response jsonb;
  v_photo_count integer;
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_visibility not in ('unlisted','discoverable') then
    raise exception using errcode='22023',message='INVALID_LISTING_VISIBILITY';
  end if;
  if p_expected_version is null or p_expected_version<1 then
    raise exception using errcode='22023',message='INVALID_EXPECTED_VERSION';
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;

  select * into v_listing
  from public.rental_listings l
  where l.id=p_listing_id and l.organization_id=p_organization_id
  for update;
  if not found then
    raise exception using errcode='P0002',message='LISTING_NOT_FOUND';
  end if;
  if not private.has_property_access(v_listing.property_id,'property.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  if not private.can_manage_workspace_rental_listing(p_organization_id,v_listing.property_id) then
    raise exception using errcode='42501',message='RENTAL_LISTING_AUTHORITY_REQUIRED';
  end if;

  v_actor_scope := 'user:'||v_actor::text;
  v_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'listingId',p_listing_id,
    'expectedVersion',p_expected_version,'visibility',p_visibility
  )::text,'UTF8')),'hex');

  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',p_organization_id,v_actor_scope,'SetRentalListingVisibility',trim(p_idempotency_key)
  ),0));

  select * into v_previous
  from private.idempotency_records r
  where r.organization_id=p_organization_id
    and r.actor_scope=v_actor_scope
    and r.route='SetRentalListingVisibility'
    and r.idempotency_key=trim(p_idempotency_key);
  if found then
    if v_previous.request_hash<>v_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if v_listing.version<>p_expected_version then
    raise exception using errcode='40001',message='LISTING_VERSION_CONFLICT';
  end if;
  if v_listing.status='closed' then
    raise exception using errcode='23514',message='LISTING_CLOSED';
  end if;
  if p_visibility='discoverable' then
    if not private.workspace_rental_listing_public(p_organization_id) then
      raise exception using errcode='23514',message='RENTAL_LISTING_PUBLIC_UNAVAILABLE';
    end if;
    if v_listing.status<>'published' then
      raise exception using errcode='23514',message='LISTING_MUST_BE_PUBLISHED_FOR_DISCOVERY';
    end if;
    if not private.rental_listing_date_available(v_listing.organization_id,v_listing.property_id,v_listing.unit_id,v_listing.available_on) then
      raise exception using errcode='23514',message='LISTING_AVAILABILITY_CONFLICT';
    end if;
    if length(trim(v_listing.summary))<20 then
      raise exception using errcode='23514',message='LISTING_SUMMARY_REQUIRED';
    end if;
    select count(*)::integer into v_photo_count
    from public.rental_listing_photos lp
    join public.document_versions dv
      on dv.id=lp.document_version_id and dv.organization_id=lp.organization_id
    join public.documents d
      on d.id=dv.document_id and d.organization_id=dv.organization_id
    where lp.listing_id=v_listing.id and lp.organization_id=p_organization_id
      and dv.upload_status='clean' and d.status='active'
      and d.document_type='rental_listing_photo'
      and d.property_id=v_listing.property_id and d.unit_id=v_listing.unit_id;
    if v_photo_count<1 then
      raise exception using errcode='23514',message='LISTING_PHOTO_REQUIRED';
    end if;
  end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at
  ) values (
    p_organization_id,v_actor,v_actor_scope,'SetRentalListingVisibility',
    trim(p_idempotency_key),v_hash,'infinity'::timestamptz
  );

  update public.rental_listings
  set visibility=p_visibility,
      discovered_at=case
        when p_visibility='discoverable' then coalesce(discovered_at,now())
        else null
      end,
      version=version+1,
      updated_at=now(),
      updated_by=v_actor
  where id=v_listing.id
  returning * into v_listing;

  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,
    correlation_id,after_data
  ) values (
    p_organization_id,v_actor,'user','rental_listing.visibility_changed',
    'rental_listing',v_listing.id,v_corr,
    jsonb_build_object(
      'status',v_listing.status,'visibility',v_listing.visibility,
      'version',v_listing.version,'discoveredAt',v_listing.discovered_at
    )
  );
  insert into private.outbox_events(
    organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload
  ) values (
    p_organization_id,'rental_listing.visibility_changed',
    'rental_listing',v_listing.id,v_corr,
    jsonb_build_object(
      'listingId',v_listing.id,'unitId',v_listing.unit_id,
      'visibility',v_listing.visibility,'version',v_listing.version
    )
  );

  v_response := jsonb_build_object(
    'listingId',v_listing.id,
    'publicId',v_listing.public_id,
    'status',v_listing.status,
    'visibility',v_listing.visibility,
    'version',v_listing.version,
    'discoveredAt',v_listing.discovered_at
  );

  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,
      resource_type='rental_listing',resource_id=v_listing.id,completed_at=now()
  where r.organization_id=p_organization_id
    and r.actor_scope=v_actor_scope
    and r.route='SetRentalListingVisibility'
    and r.idempotency_key=trim(p_idempotency_key);
  return v_response;
end;
$$;

create or replace function public.rotate_rental_listing_link(
  p_organization_id uuid,
  p_listing_id uuid,
  p_expected_version integer,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_listing public.rental_listings%rowtype;
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_old_public_id uuid;
  v_corr uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='INVALID_EXPECTED_VERSION'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  select * into v_listing from public.rental_listings l
  where l.id=p_listing_id and l.organization_id=p_organization_id for update;
  if not found then raise exception using errcode='P0002',message='LISTING_NOT_FOUND'; end if;
  if not private.has_property_access(v_listing.property_id,'property.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  if not private.can_manage_workspace_rental_listing(p_organization_id,v_listing.property_id) then
    raise exception using errcode='42501',message='RENTAL_LISTING_AUTHORITY_REQUIRED';
  end if;

  v_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'listingId',p_listing_id,'expectedVersion',p_expected_version
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor
    and r.route='RotateRentalListingLink' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if v_listing.version<>p_expected_version then raise exception using errcode='40001',message='LISTING_VERSION_CONFLICT'; end if;
  if v_listing.status='closed' then raise exception using errcode='23514',message='LISTING_CLOSED'; end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at
  ) values (
    p_organization_id,v_actor,'RotateRentalListingLink',p_idempotency_key,v_hash,'infinity'::timestamptz
  );
  v_old_public_id := v_listing.public_id;
  update public.rental_listings set
    public_id=gen_random_uuid(),version=version+1,updated_at=now(),updated_by=v_actor
  where id=v_listing.id
  returning * into v_listing;

  insert into audit.audit_events(
    organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data
  ) values (
    p_organization_id,v_actor,'user','rental_listing.link_rotated','rental_listing',v_listing.id,v_corr,
    jsonb_build_object('version',v_listing.version)
  );
  insert into private.outbox_events(
    organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload
  ) values (
    p_organization_id,'rental_listing.link_rotated','rental_listing',v_listing.id,v_corr,
    jsonb_build_object('listingId',v_listing.id,'version',v_listing.version)
  );

  v_response := jsonb_build_object(
    'listingId',v_listing.id,'publicId',v_listing.public_id,'previousPublicId',v_old_public_id,
    'status',v_listing.status,'visibility',v_listing.visibility,'version',v_listing.version
  );
  update private.idempotency_records r set
    state='completed',response_status=200,response_body=v_response,
    resource_type='rental_listing',resource_id=v_listing.id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor
    and r.route='RotateRentalListingLink' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;

create or replace function public.search_public_rental_listings(
  p_country_code text default null,
  p_subdivision_code text default null,
  p_locality text default null,
  p_min_rent_minor bigint default null,
  p_max_rent_minor bigint default null,
  p_min_bedrooms numeric default null,
  p_unit_type text default null,
  p_available_by date default null,
  p_after_discovered_at timestamptz default null,
  p_after_id uuid default null,
  p_limit integer default 12
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_country text := nullif(upper(trim(coalesce(p_country_code,''))),'');
  v_subdivision text := nullif(trim(coalesce(p_subdivision_code,'')),'');
  v_locality text := nullif(trim(coalesce(p_locality,'')),'');
  v_unit_type text := nullif(trim(coalesce(p_unit_type,'')),'');
  v_items jsonb;
  v_has_more boolean;
  v_next_at timestamptz;
  v_next_id uuid;
begin
  if p_limit is null or p_limit not between 1 and 24 then
    raise exception using errcode='22023',message='INVALID_DISCOVERY_LIMIT';
  end if;
  if v_country is not null and v_country not in ('US','CA','MX') then
    raise exception using errcode='22023',message='INVALID_DISCOVERY_COUNTRY';
  end if;
  if (v_subdivision is not null and length(v_subdivision)>100)
    or (v_locality is not null and length(v_locality)>200)
    or (v_unit_type is not null and length(v_unit_type)>100) then
    raise exception using errcode='22023',message='INVALID_DISCOVERY_FILTER';
  end if;
  if p_min_rent_minor is not null and p_min_rent_minor<0
    or p_max_rent_minor is not null and p_max_rent_minor<0
    or p_min_rent_minor is not null and p_max_rent_minor is not null
      and p_min_rent_minor>p_max_rent_minor then
    raise exception using errcode='22023',message='INVALID_DISCOVERY_RENT_RANGE';
  end if;

  if p_min_bedrooms is not null and (p_min_bedrooms<0 or p_min_bedrooms>100) then
    raise exception using errcode='22023',message='INVALID_DISCOVERY_BEDROOMS';
  end if;
  if (p_after_discovered_at is null) <> (p_after_id is null) then
    raise exception using errcode='22023',message='INVALID_DISCOVERY_CURSOR';
  end if;

  with matches as (
    select l.*,p.time_zone
    from public.rental_listings l
    join public.properties p
      on p.id=l.property_id and p.organization_id=l.organization_id
    where l.status='published'
      and private.workspace_rental_listing_public(l.organization_id)
      and private.rental_listing_date_available(l.organization_id,l.property_id,l.unit_id,l.available_on)
      and l.visibility='discoverable'
      and l.discovered_at is not null
      and (v_country is null or l.country_code=v_country)
      and (v_subdivision is null or lower(l.subdivision_code)=lower(v_subdivision))
      and (v_locality is null or lower(l.locality)=lower(v_locality))
      and (p_min_rent_minor is null or l.rent_amount_minor>=p_min_rent_minor)
      and (p_max_rent_minor is null or l.rent_amount_minor<=p_max_rent_minor)
      and (p_min_bedrooms is null or l.bedrooms>=p_min_bedrooms)
      and (v_unit_type is null or lower(l.unit_type)=lower(v_unit_type))
      and (p_available_by is null or l.available_on<=p_available_by)
      and (
        p_after_discovered_at is null
        or (l.discovered_at,l.id)<(p_after_discovered_at,p_after_id)
      )
      and exists (
        select 1
        from public.rental_listing_photos lp
        join public.document_versions dv
          on dv.id=lp.document_version_id and dv.organization_id=lp.organization_id
        join public.documents d
          on d.id=dv.document_id and d.organization_id=dv.organization_id
        where lp.listing_id=l.id and lp.organization_id=l.organization_id
          and dv.upload_status='clean'
          and d.status='active'
          and d.document_type='rental_listing_photo'
          and d.property_id=l.property_id and d.unit_id=l.unit_id
      )
    order by l.discovered_at desc,l.id desc
    limit p_limit+1
  ),
  page as (
    select * from matches
    order by discovered_at desc,id desc
    limit p_limit
  )

  select
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'publicId',q.public_id,
          'title',q.title,
          'summary',left(q.summary,360),
          'rentAmountMinor',q.rent_amount_minor,
          'currencyCode',q.currency_code,
          'availableOn',q.available_on,
          'unitType',q.unit_type,
          'bedrooms',q.bedrooms,
          'bathrooms',q.bathrooms,
          'timeZone',q.time_zone,
          'location',jsonb_build_object(
            'locality',q.locality,
            'subdivisionCode',q.subdivision_code,
            'countryCode',q.country_code
          ),
          'discoveredAt',q.discovered_at,
          'heroPhoto',(
            select jsonb_build_object(
              'storageBucket',dv.storage_bucket,
              'storagePath',dv.storage_path,
              'mimeType',dv.mime_type,
              'altText',lp.alt_text
            )
            from public.rental_listing_photos lp
            join public.document_versions dv
              on dv.id=lp.document_version_id and dv.organization_id=lp.organization_id
            join public.documents d
              on d.id=dv.document_id and d.organization_id=dv.organization_id
            where lp.listing_id=q.id and lp.organization_id=q.organization_id
              and dv.upload_status='clean'
              and d.status='active'
              and d.document_type='rental_listing_photo'
              and d.property_id=q.property_id and d.unit_id=q.unit_id
            order by lp.sort_order
            limit 1
          )
        )
        order by q.discovered_at desc,q.id desc
      )
      from page q
    ),'[]'::jsonb),
    (select count(*)>p_limit from matches),
    (select q.discovered_at from page q order by q.discovered_at desc,q.id desc offset p_limit-1 limit 1),
    (select q.id from page q order by q.discovered_at desc,q.id desc offset p_limit-1 limit 1)
  into v_items,v_has_more,v_next_at,v_next_id;

  return jsonb_build_object(
    'items',v_items,
    'nextCursor',case when v_has_more then jsonb_build_object(
      'discoveredAt',v_next_at,
      'id',v_next_id
    ) else null end
  );
end;
$$;

create or replace function public.get_public_rental_listing(p_public_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'publicId',l.public_id,
    'canApply',private.workspace_rental_applications_enabled(l.organization_id),
    'title',l.title,
    'summary',l.summary,
    'rentAmountMinor',l.rent_amount_minor,
    'currencyCode',l.currency_code,
    'availableOn',l.available_on,
    'unitType',l.unit_type,
    'bedrooms',l.bedrooms,
    'bathrooms',l.bathrooms,
    'timeZone',p.time_zone,
    'location',jsonb_build_object(
      'locality',l.locality,
      'subdivisionCode',l.subdivision_code,
      'countryCode',l.country_code
    ),
    'leaseTermText',l.lease_term_text,
    'petsText',l.pets_text,
    'utilitiesText',l.utilities_text,
    'parkingText',l.parking_text,
    'applicationRequirements',l.application_requirements,
    'visibility',l.visibility,
    'publishedAt',l.published_at,
    'discoveredAt',l.discovered_at,
    'photos',coalesce((

      select jsonb_agg(jsonb_build_object(
        'documentVersionId',lp.document_version_id,
        'storageBucket',dv.storage_bucket,
        'storagePath',dv.storage_path,
        'mimeType',dv.mime_type,
        'altText',lp.alt_text,
        'sortOrder',lp.sort_order
      ) order by lp.sort_order)
      from public.rental_listing_photos lp
      join public.document_versions dv
        on dv.id=lp.document_version_id and dv.organization_id=lp.organization_id
      join public.documents d
        on d.id=dv.document_id and d.organization_id=dv.organization_id
      where lp.listing_id=l.id and lp.organization_id=l.organization_id
        and dv.upload_status='clean'
        and d.status='active'
        and d.document_type='rental_listing_photo'
        and d.property_id=l.property_id and d.unit_id=l.unit_id
    ),'[]'::jsonb)
  )
  from public.rental_listings l
  join public.properties p
    on p.id=l.property_id and p.organization_id=l.organization_id
  where l.public_id=p_public_id
    and l.status='published'
    and private.workspace_rental_listing_public(l.organization_id)
    and private.rental_listing_date_available(l.organization_id,l.property_id,l.unit_id,l.available_on)
    and l.visibility in ('unlisted','discoverable')
    and exists (
      select 1
      from public.rental_listing_photos lp
      join public.document_versions dv
        on dv.id=lp.document_version_id and dv.organization_id=lp.organization_id
      join public.documents d
        on d.id=dv.document_id and d.organization_id=dv.organization_id
      where lp.listing_id=l.id and lp.organization_id=l.organization_id
        and dv.upload_status='clean'
        and d.status='active'
        and d.document_type='rental_listing_photo'
        and d.property_id=l.property_id and d.unit_id=l.unit_id
    )
$$;

create or replace function private.check_prospect_listing_availability()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  v_listing public.rental_listings%rowtype;
  v_requested_on date;
begin
  select l.* into v_listing from public.rental_listings l
  where l.id=new.listing_id and l.organization_id=new.organization_id
    and l.property_id=new.property_id and l.unit_id=new.unit_id and l.status='published';
  if not found then return new; end if;
  if not private.workspace_rental_listing_public(v_listing.organization_id)
    or (tg_table_name='rental_applications' and not private.workspace_rental_applications_enabled(v_listing.organization_id)) then
    raise exception using errcode='P0002',message='LISTING_NOT_AVAILABLE';
  end if;
  v_requested_on:=v_listing.available_on;
  if tg_table_name='rental_applications' then
    v_requested_on:=new.desired_move_in_on;
  end if;
  if not private.rental_listing_date_available(v_listing.organization_id,v_listing.property_id,v_listing.unit_id,v_listing.available_on)
    or (v_requested_on<>v_listing.available_on and not private.rental_listing_date_available(
      v_listing.organization_id,v_listing.property_id,v_listing.unit_id,v_requested_on))
  then raise exception using errcode='P0002',message='LISTING_NOT_AVAILABLE'; end if;
  return new;
end;
$$;

create or replace function private.rental_notification_operator(p_org uuid,p_property uuid,p_listing uuid,p_recipient uuid default null)
returns table(user_id uuid,locale text)
language sql stable set search_path = ''
as $$
  select m.user_id,case when p.locale in ('en-US','en-CA','es-MX','fr-CA') then p.locale else 'en-US' end
  from public.rental_listings l
  join public.organizations o on o.id=l.organization_id
  join public.organization_memberships m on m.organization_id=o.id
  join public.role_definitions rd on rd.code=m.role_code
  join public.profiles p on p.user_id=m.user_id and p.status='active'
  join auth.users u on u.id=m.user_id
  where l.id=p_listing and l.organization_id=p_org and l.property_id=p_property
    and o.status in ('trial','active')
    and (o.customer_path='self_managing' or m.role_code='org_owner')
    and ((p_recipient is null and m.role_code='org_owner') or m.user_id=p_recipient)
    and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
    and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
    and exists(select 1 from public.role_permissions rp where rp.role_code=m.role_code
      and (rp.permission_code in ('*','lease.manage') or (p_recipient is null and rp.permission_code='property.manage')))
    and (
      exists(select 1 from public.membership_property_scopes s where s.organization_id=m.organization_id
        and s.membership_id=m.id and s.property_id=p_property)
      or (rd.organization_wide_allowed and not exists(
        select 1 from public.membership_property_scopes s where s.membership_id=m.id
      ))
    )
  order by (m.user_id=l.created_by) desc nulls last,m.starts_at,m.created_at,m.id
  limit 1
$$;

create or replace function private.enqueue_verified_rental_inquiry_notification()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into private.notification_jobs (
    organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key
  )
  select new.organization_id,'message_rental_inquiry_received',
    case when p.locale in ('en-US','en-CA','es-MX','fr-CA') then p.locale else 'en-US' end,'email',m.user_id,
    jsonb_strip_nulls(jsonb_build_object(
      'unitId',new.unit_id,'inquiryReference',new.public_reference,'listingTitle',l.title,'topic',new.topic
    )),
    'rental-inquiry-landlord:'||new.id::text||':'||m.user_id::text
  from public.rental_listings l
  join public.organizations o on o.id=l.organization_id
  join public.organization_memberships m on m.organization_id=o.id and m.role_code='org_owner'
  join public.role_definitions rd on rd.code=m.role_code
  join public.profiles p on p.user_id=m.user_id and p.status='active'
  join auth.users u on u.id=m.user_id
  where l.id=new.listing_id and l.organization_id=new.organization_id
    and l.property_id=new.property_id and l.unit_id=new.unit_id
    and o.status in ('trial','active')
    and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
    and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
    and exists (
      select 1 from public.role_permissions rp where rp.role_code=m.role_code
        and rp.permission_code in ('*','lease.manage','property.manage')
    )
    and (
      exists (
        select 1 from public.membership_property_scopes s
        where s.organization_id=m.organization_id and s.membership_id=m.id and s.property_id=new.property_id
      )
      or (
        rd.organization_wide_allowed and not exists (
          select 1 from public.membership_property_scopes s where s.membership_id=m.id
        )
      )
    )
  -- Prefer the listing's owner-publisher. Otherwise choose the earliest effective eligible owner.
  order by (m.user_id=l.created_by) desc nulls last,m.starts_at,m.created_at,m.id
  limit 1
  on conflict (channel,idempotency_key) do nothing;

  return new;
end;
$$;

create function private.professional_rental_notice_recipient_allowed(p_org uuid,p_template text,p_payload jsonb,p_recipient uuid)
returns boolean language sql stable set search_path='' as $$
  select not exists (select 1 from public.organizations o where o.id=p_org and o.customer_path='property_manager')
    or p_template not in ('message_rental_inquiry_received','message_rental_inquiry_reply','message_rental_tour_received','message_rental_tour_reply')
    or exists (
      select 1 from (
        select i.property_id,i.listing_id from public.rental_inquiries i
        where p_template in ('message_rental_inquiry_received','message_rental_inquiry_reply') and i.organization_id=p_org
          and i.unit_id::text=p_payload->>'unitId' and i.public_reference=p_payload->>'inquiryReference' and i.verified_at is not null
        union all
        select t.property_id,t.listing_id from public.rental_tour_requests t
        where p_template in ('message_rental_tour_received','message_rental_tour_reply') and t.organization_id=p_org
          and t.unit_id::text=p_payload->>'unitId' and t.public_reference=p_payload->>'tourReference' and t.verified_at is not null
      ) cases
      cross join lateral private.rental_notification_operator(p_org,cases.property_id,cases.listing_id,p_recipient) recipient
      where recipient.user_id=p_recipient
    );
$$;
revoke all on function private.professional_rental_notice_recipient_allowed(uuid,text,jsonb,uuid) from public,anon,authenticated,service_role;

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
      and j.template_code in ('message_rental_inquiry_received','message_rental_inquiry_reply','message_rental_tour_received','message_rental_tour_reply')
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

create function public.get_professional_rental_unit_access(p_organization_id uuid,p_unit_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_property_id uuid;
begin
  perform private.enter_organization_context(p_organization_id);
  select u.property_id into v_property_id from public.units u
  join public.properties p on p.id=u.property_id and p.organization_id=u.organization_id
  join public.organizations o on o.id=u.organization_id and o.customer_path='property_manager'
  where u.organization_id=p_organization_id and u.id=p_unit_id and u.archived_at is null
    and u.operational_status='active' and p.archived_at is null and p.status<>'archived'
    and (private.has_property_access(u.property_id,'lease.manage') or private.has_property_access(u.property_id,'property.manage'));
  if not found then raise exception using errcode='P0002',message='PROFESSIONAL_RENTAL_UNAVAILABLE'; end if;
  return jsonb_build_object('propertyId',v_property_id,'canManageListing',private.can_manage_workspace_rental_listing(p_organization_id,v_property_id));
end;
$$;
revoke all on function public.get_professional_rental_unit_access(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_professional_rental_unit_access(uuid,uuid) to authenticated;

commit;
