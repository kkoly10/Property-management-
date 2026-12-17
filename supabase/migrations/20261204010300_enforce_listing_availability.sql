begin;

-- A listing uses its advertised day, or today once that day has passed. An
-- active episode with an elapsed recorded term still holds today's availability
-- until possession is returned. Future nonoverlapping dates may be advertised.
create function private.rental_listing_date_available(
  p_organization_id uuid,p_property_id uuid,p_unit_id uuid,p_available_on date
) returns boolean language sql stable security definer set search_path='' as $$
  select not exists (
    select 1 from public.tenancies t
    cross join lateral (select (statement_timestamp() at time zone p.time_zone)::date as today) local_day
    where t.organization_id=p.organization_id and t.property_id=p.id and t.unit_id=u.id
      and t.status in ('scheduled','active','notice_given','move_out_in_progress')
      and (
        daterange(t.possession_start,t.possession_end,'[]') @> greatest(p_available_on,local_day.today)
        or (p_available_on<=local_day.today and t.possession_start<=local_day.today
          and t.status in ('active','notice_given','move_out_in_progress'))
      )
  ) and not private.unit_handback_blocks_start(p.organization_id,u.id,
    greatest(p_available_on,(statement_timestamp() at time zone p.time_zone)::date))
  from public.properties p join public.units u
    on u.organization_id=p.organization_id and u.property_id=p.id
  where p.organization_id=p_organization_id and p.id=p_property_id and u.id=p_unit_id;
$$;
revoke all on function private.rental_listing_date_available(uuid,uuid,uuid,date) from public,anon,authenticated,service_role;

create function private.pause_unavailable_rental_listings(
  p_organization_id uuid,p_property_id uuid,p_unit_id uuid,p_tenancy_id uuid
) returns void language plpgsql security definer set search_path='' as $$
declare
  v_listing public.rental_listings%rowtype;
  v_correlation uuid:=gen_random_uuid();
begin
  for v_listing in
    update public.rental_listings l set status='paused',version=l.version+1,updated_at=now()
    where l.status='published' and (p_unit_id is null or (
      l.organization_id=p_organization_id and l.property_id=p_property_id and l.unit_id=p_unit_id))
      and not private.rental_listing_date_available(l.organization_id,l.property_id,l.unit_id,l.available_on)
    returning l.*
  loop
    insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (v_listing.organization_id,'system','rental_listing.status_changed','rental_listing',v_listing.id,v_correlation,
      jsonb_build_object('status','paused','visibility',v_listing.visibility,'version',v_listing.version,
        'reason','tenancy_availability_changed','tenancyId',p_tenancy_id));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (v_listing.organization_id,'rental_listing.status_changed','rental_listing',v_listing.id,v_correlation,
      jsonb_build_object('listingId',v_listing.id,'status','paused','version',v_listing.version));
  end loop;
end;
$$;
revoke all on function private.pause_unavailable_rental_listings(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function private.pause_listing_for_reserved_dates()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform private.pause_unavailable_rental_listings(new.organization_id,new.property_id,new.unit_id,new.id);
  return new;
end;
$$;
revoke all on function private.pause_listing_for_reserved_dates() from public,anon,authenticated,service_role;
create trigger pause_listing_for_reserved_dates
  after insert or update of status,possession_start,possession_end on public.tenancies
  for each row execute function private.pause_listing_for_reserved_dates();

-- Existing prospect submissions, private threads, and their histories are kept.
-- Public admission RPCs already hold a shared listing lock before inserting.
create function private.check_prospect_listing_availability()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  v_listing public.rental_listings%rowtype;
  v_requested_on date;
begin
  select l.* into v_listing from public.rental_listings l
  where l.id=new.listing_id and l.organization_id=new.organization_id
    and l.property_id=new.property_id and l.unit_id=new.unit_id and l.status='published';
  if not found then return new; end if;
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
revoke all on function private.check_prospect_listing_availability() from public,anon,authenticated,service_role;
create trigger check_prospect_listing_availability before insert on public.rental_inquiries
  for each row execute function private.check_prospect_listing_availability();
create trigger check_prospect_listing_availability before insert on public.rental_tour_requests
  for each row execute function private.check_prospect_listing_availability();
create trigger check_prospect_listing_availability before insert on public.rental_applications
  for each row execute function private.check_prospect_listing_availability();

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
  if not exists(select 1 from public.organizations o where o.id=p_organization_id and o.customer_path='self_managing') then
    raise exception using errcode='42501',message='SELF_MANAGING_WORKSPACE_REQUIRED';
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
  if not exists(
    select 1 from public.organizations o
    where o.id=p_organization_id and o.customer_path='self_managing'
  ) then
    raise exception using errcode='42501',message='SELF_MANAGING_WORKSPACE_REQUIRED';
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

-- Give previously conflicting listings the same audited pause as future writes,
-- so a later handback cannot silently make an already stale publication public.
select private.pause_unavailable_rental_listings(null,null,null,null);

commit;
