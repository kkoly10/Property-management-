-- Editing the records an operator typed once and could never correct: a resident's contact details,
-- a property's name and street address, and a unit's label.
--
-- Each edit is a command (auth gate, idempotency key + request hash, scoped authorization, audit +
-- outbox) with optimistic concurrency, so two managers editing the same record cannot silently
-- overwrite each other. public.properties already carries `version`; people and units gain
-- `row_version` (named so it can never be confused with properties.version in a join).
--
-- Resident email rule: while the resident has ACTIVE portal access the email is the address their
-- portal login was invited at, so changing it is refused (RESIDENT_EMAIL_LOCKED) — names and phone
-- stay editable. When an invitation is only pending, changing the email cancels it in the same
-- transaction (pending invitations superseded, invited relationships revoked) so the old address can
-- no longer accept, and the operator re-invites the corrected address.

begin;

alter table public.people add column if not exists row_version integer not null default 1 check (row_version > 0);
alter table public.units add column if not exists row_version integer not null default 1 check (row_version > 0);

-- Read model for the edit form: current values, the version to send back, and whether the email is
-- locked by portal access. user_relationships is admin-readable only, so a scoped manager needs this.
create or replace function public.get_resident_contact(
  p_organization_id uuid,
  p_person_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_person public.people%rowtype;
  v_can_manage boolean;
  v_can_read boolean;
  v_portal text;
begin
  if v_actor_id is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  select * into v_person
  from public.people p
  where p.id=p_person_id and p.organization_id=p_organization_id and p.archived_at is null;
  if not found then
    raise exception using errcode='P0002',message='RESIDENT_NOT_FOUND';
  end if;
  v_can_manage := private.has_unscoped_org_permission(p_organization_id,'resident.manage') or exists (
    select 1
    from public.household_members hm
    join public.tenancies t on t.organization_id=hm.organization_id and t.household_id=hm.household_id
    where hm.organization_id=p_organization_id and hm.person_id=p_person_id
      and private.has_property_access(t.property_id,'resident.manage')
  );
  v_can_read := v_can_manage or private.has_unscoped_org_permission(p_organization_id,'resident.read') or exists (
    select 1
    from public.household_members hm
    join public.tenancies t on t.organization_id=hm.organization_id and t.household_id=hm.household_id
    where hm.organization_id=p_organization_id and hm.person_id=p_person_id
      and private.has_property_access(t.property_id,'resident.read')
  );
  if not v_can_read then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  v_portal := case
    when exists (
      select 1 from public.user_relationships ur
      where ur.organization_id=p_organization_id and ur.relationship_type='resident_person'
        and ur.relationship_id=p_person_id and ur.status='active'
    ) then 'active'
    when exists (
      select 1 from public.invitations i
      where i.organization_id=p_organization_id and i.relationship_type='resident_person'
        and i.relationship_id=p_person_id and i.status='pending'
    ) then 'invited'
    else 'none'
  end;
  return jsonb_build_object(
    'personId',v_person.id,
    'organizationId',v_person.organization_id,
    'firstName',v_person.first_name,
    'lastName',v_person.last_name,
    'email',v_person.email::text,
    'phoneE164',v_person.phone_e164,
    'version',v_person.row_version,
    'portalAccess',v_portal,
    'canEdit',v_can_manage
  );
end;
$$;
revoke all on function public.get_resident_contact(uuid,uuid) from public,anon;
grant execute on function public.get_resident_contact(uuid,uuid) to authenticated;

create or replace function public.update_resident_contact(
  p_organization_id uuid,
  p_person_id uuid,
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone_e164 text,
  p_expected_version integer,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_key text := trim(coalesce(p_idempotency_key,''));
  v_first_name text := trim(coalesce(p_first_name,''));
  v_last_name text := trim(coalesce(p_last_name,''));
  v_email text := nullif(trim(coalesce(p_email,'')),'');
  v_phone text := nullif(trim(coalesce(p_phone_e164,'')),'');
  v_person public.people%rowtype;
  v_authorized boolean;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_changed text[] := '{}'::text[];
  v_email_changed boolean;
  v_superseded_ids uuid[] := '{}'::uuid[];
  v_revoked_relationships integer := 0;
  v_previous_version integer;
  v_response jsonb;
begin
  if v_actor_id is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if length(v_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if length(v_first_name) not between 1 and 100 or length(v_last_name) not between 1 and 100 then
    raise exception using errcode='22023',message='INVALID_RESIDENT_NAME';
  end if;
  if v_email is not null and (
    length(v_email) not between 3 and 254
    or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ) then
    raise exception using errcode='22023',message='INVALID_EMAIL';
  end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception using errcode='22023',message='INVALID_PHONE';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception using errcode='22023',message='INVALID_VERSION';
  end if;

  select * into v_person
  from public.people p
  where p.id=p_person_id and p.organization_id=p_organization_id and p.archived_at is null;
  if not found then
    raise exception using errcode='P0002',message='RESIDENT_NOT_FOUND';
  end if;
  -- Mirrors the people read policy's manage arm: org-wide resident.manage, or resident.manage on a
  -- property where this person belongs to a household's tenancy.
  v_authorized := private.has_unscoped_org_permission(p_organization_id,'resident.manage') or exists (
    select 1
    from public.household_members hm
    join public.tenancies t on t.organization_id=hm.organization_id and t.household_id=hm.household_id
    where hm.organization_id=p_organization_id and hm.person_id=p_person_id
      and private.has_property_access(t.property_id,'resident.manage')
  );
  if not v_authorized then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,
    'personId',p_person_id,
    'firstName',v_first_name,
    'lastName',v_last_name,
    'email',lower(v_email),
    'phoneE164',v_phone,
    'expectedVersion',p_expected_version
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',p_organization_id,v_actor_id,'UpdateResidentContact',v_key
  ),0));

  select * into v_previous
  from private.idempotency_records r
  where r.organization_id=p_organization_id
    and r.actor_scope='user:'||v_actor_id::text
    and r.route='UpdateResidentContact'
    and r.idempotency_key=v_key;
  if found then
    if v_previous.request_hash<>v_request_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    if v_previous.state='completed' then
      return v_previous.response_body||jsonb_build_object('idempotentReplay',true);
    end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  -- Guards that depend on current state run after the replay short-circuit.
  select * into v_person from public.people p where p.id=p_person_id for update;
  if v_person.row_version<>p_expected_version then
    raise exception using errcode='40001',message='RESIDENT_VERSION_CONFLICT';
  end if;
  v_email_changed := lower(coalesce(v_person.email::text,''))<>lower(coalesce(v_email,''));
  if v_email_changed then
    perform 1 from public.user_relationships ur
    where ur.organization_id=p_organization_id and ur.relationship_type='resident_person'
      and ur.relationship_id=p_person_id
    for update;
    if exists (
      select 1 from public.user_relationships ur
      where ur.organization_id=p_organization_id and ur.relationship_type='resident_person'
        and ur.relationship_id=p_person_id and ur.status='active'
    ) then
      raise exception using errcode='23514',message='RESIDENT_EMAIL_LOCKED';
    end if;
  end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at
  ) values (
    p_organization_id,v_actor_id,'user:'||v_actor_id::text,'UpdateResidentContact',v_key,
    v_request_hash,now()+interval '24 hours'
  );

  if v_person.first_name<>v_first_name then v_changed := v_changed||'firstName'::text; end if;
  if v_person.last_name<>v_last_name then v_changed := v_changed||'lastName'::text; end if;
  if v_email_changed or coalesce(v_person.email::text,'')<>coalesce(v_email,'') then v_changed := v_changed||'email'::text; end if;
  if coalesce(v_person.phone_e164,'')<>coalesce(v_phone,'') then v_changed := v_changed||'phoneE164'::text; end if;
  v_previous_version := v_person.row_version;

  if cardinality(v_changed)>0 then
    update public.people p
    set first_name=v_first_name,last_name=v_last_name,email=v_email,phone_e164=v_phone,
        row_version=p.row_version+1
    where p.id=p_person_id
    returning * into v_person;

    if v_email_changed then
      with superseded as (
        update public.invitations i
        set status='superseded',revoked_at=now()
        where i.organization_id=p_organization_id
          and i.invitation_type='resident_relationship'
          and i.relationship_type='resident_person'
          and i.relationship_id=p_person_id
          and i.status='pending'
        returning i.id
      )
      select coalesce(array_agg(id order by id),'{}'::uuid[]) into v_superseded_ids from superseded;
      update public.user_relationships ur
      set status='revoked'
      where ur.organization_id=p_organization_id and ur.relationship_type='resident_person'
        and ur.relationship_id=p_person_id and ur.status='invited';
      get diagnostics v_revoked_relationships = row_count;

      insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
      select p_organization_id,v_actor_id,'user','invitation.superseded','invitation',invitation_id,v_correlation_id,
        jsonb_build_object('status','pending'),
        jsonb_build_object('status','superseded','reason','residentEmailChanged','personId',p_person_id)
      from unnest(v_superseded_ids) invitation_id;
    end if;

    -- Field names and versions only: the audit trail must not become a second copy of contact data.
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (p_organization_id,v_actor_id,'user','resident.contact_updated','person',p_person_id,v_correlation_id,
      jsonb_build_object('version',v_previous_version),
      jsonb_build_object('version',v_person.row_version,'changedFields',to_jsonb(v_changed),
        'canceledInvitations',cardinality(v_superseded_ids),'revokedPortalInvites',v_revoked_relationships));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'resident.contact_updated','person',p_person_id,v_correlation_id,
      jsonb_build_object('personId',p_person_id,'version',v_person.row_version,'changedFields',to_jsonb(v_changed),
        'canceledInvitations',cardinality(v_superseded_ids)));
  end if;

  v_response := jsonb_build_object(
    'personId',v_person.id,
    'firstName',v_person.first_name,
    'lastName',v_person.last_name,
    'email',v_person.email::text,
    'phoneE164',v_person.phone_e164,
    'version',v_person.row_version,
    'changedFields',to_jsonb(v_changed),
    'canceledInvitations',cardinality(v_superseded_ids)
  );
  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='person',
      resource_id=p_person_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_scope='user:'||v_actor_id::text
    and r.route='UpdateResidentContact' and r.idempotency_key=v_key;
  return v_response;
end;
$$;
revoke all on function public.update_resident_contact(uuid,uuid,text,text,text,text,integer,text) from public,anon;
grant execute on function public.update_resident_contact(uuid,uuid,text,text,text,text,integer,text) to authenticated;

create or replace function public.update_property_details(
  p_organization_id uuid,
  p_property_id uuid,
  p_name text,
  p_address_line1 text,
  p_address_line2 text,
  p_locality text,
  p_subdivision_code text,
  p_postal_code text,
  p_expected_version integer,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_key text := trim(coalesce(p_idempotency_key,''));
  v_name text := trim(coalesce(p_name,''));
  v_line1 text := trim(coalesce(p_address_line1,''));
  v_line2 text := nullif(trim(coalesce(p_address_line2,'')),'');
  v_locality text := nullif(trim(coalesce(p_locality,'')),'');
  v_subdivision text := nullif(upper(trim(coalesce(p_subdivision_code,''))),'');
  v_postal text := nullif(upper(trim(coalesce(p_postal_code,''))),'');
  v_property public.properties%rowtype;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_changed text[] := '{}'::text[];
  v_previous_version integer;
  v_response jsonb;
begin
  if v_actor_id is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if length(v_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if length(v_name) not between 1 and 160 then
    raise exception using errcode='22023',message='INVALID_PROPERTY_NAME';
  end if;
  if length(v_line1) not between 1 and 200 or length(coalesce(v_line2,''))>200
     or length(coalesce(v_locality,''))>120 or length(coalesce(v_subdivision,''))>20
     or length(coalesce(v_postal,''))>20 then
    raise exception using errcode='22023',message='INVALID_PROPERTY_ADDRESS';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception using errcode='22023',message='INVALID_VERSION';
  end if;

  select * into v_property
  from public.properties p
  where p.id=p_property_id and p.organization_id=p_organization_id;
  if not found then
    raise exception using errcode='P0002',message='PROPERTY_NOT_FOUND';
  end if;
  if not private.has_property_access(p_property_id,'property.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,
    'propertyId',p_property_id,
    'name',v_name,
    'addressLine1',v_line1,
    'addressLine2',v_line2,
    'locality',v_locality,
    'subdivisionCode',v_subdivision,
    'postalCode',v_postal,
    'expectedVersion',p_expected_version
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',p_organization_id,v_actor_id,'UpdatePropertyDetails',v_key
  ),0));

  select * into v_previous
  from private.idempotency_records r
  where r.organization_id=p_organization_id
    and r.actor_scope='user:'||v_actor_id::text
    and r.route='UpdatePropertyDetails'
    and r.idempotency_key=v_key;
  if found then
    if v_previous.request_hash<>v_request_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    if v_previous.state='completed' then
      return v_previous.response_body||jsonb_build_object('idempotentReplay',true);
    end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select * into v_property from public.properties p where p.id=p_property_id for update;
  if v_property.archived_at is not null or v_property.status='archived' then
    raise exception using errcode='22023',message='PROPERTY_ARCHIVED';
  end if;
  if v_property.version<>p_expected_version then
    raise exception using errcode='40001',message='PROPERTY_VERSION_CONFLICT';
  end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at
  ) values (
    p_organization_id,v_actor_id,'user:'||v_actor_id::text,'UpdatePropertyDetails',v_key,
    v_request_hash,now()+interval '24 hours'
  );

  if v_property.name<>v_name then v_changed := v_changed||'name'::text; end if;
  if v_property.address_line1<>v_line1 then v_changed := v_changed||'addressLine1'::text; end if;
  if coalesce(v_property.address_line2,'')<>coalesce(v_line2,'') then v_changed := v_changed||'addressLine2'::text; end if;
  if coalesce(v_property.locality,'')<>coalesce(v_locality,'') then v_changed := v_changed||'locality'::text; end if;
  if coalesce(v_property.subdivision_code,'')<>coalesce(v_subdivision,'') then v_changed := v_changed||'subdivisionCode'::text; end if;
  if coalesce(v_property.postal_code,'')<>coalesce(v_postal,'') then v_changed := v_changed||'postalCode'::text; end if;
  v_previous_version := v_property.version;

  if cardinality(v_changed)>0 then
    update public.properties p
    set name=v_name,address_line1=v_line1,address_line2=v_line2,locality=v_locality,
        subdivision_code=v_subdivision,postal_code=v_postal,updated_by=v_actor_id,version=p.version+1
    where p.id=p_property_id
    returning * into v_property;

    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (p_organization_id,v_actor_id,'user','property.updated','property',p_property_id,v_correlation_id,
      jsonb_build_object('version',v_previous_version),
      jsonb_build_object('version',v_property.version,'changedFields',to_jsonb(v_changed)));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'property.updated','property',p_property_id,v_correlation_id,
      jsonb_build_object('propertyId',p_property_id,'version',v_property.version,'changedFields',to_jsonb(v_changed)));
  end if;

  v_response := jsonb_build_object(
    'propertyId',v_property.id,
    'name',v_property.name,
    'addressLine1',v_property.address_line1,
    'addressLine2',v_property.address_line2,
    'locality',v_property.locality,
    'subdivisionCode',v_property.subdivision_code,
    'postalCode',v_property.postal_code,
    'version',v_property.version,
    'changedFields',to_jsonb(v_changed)
  );
  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='property',
      resource_id=p_property_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_scope='user:'||v_actor_id::text
    and r.route='UpdatePropertyDetails' and r.idempotency_key=v_key;
  return v_response;
end;
$$;
revoke all on function public.update_property_details(uuid,uuid,text,text,text,text,text,text,integer,text) from public,anon;
grant execute on function public.update_property_details(uuid,uuid,text,text,text,text,text,text,integer,text) to authenticated;

create or replace function public.update_unit_label(
  p_organization_id uuid,
  p_unit_id uuid,
  p_unit_code text,
  p_expected_version integer,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_key text := trim(coalesce(p_idempotency_key,''));
  v_code text := trim(coalesce(p_unit_code,''));
  v_unit public.units%rowtype;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_previous_code text;
  v_previous_version integer;
  v_changed boolean;
  v_response jsonb;
begin
  if v_actor_id is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if length(v_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if length(v_code) not between 1 and 80 then
    raise exception using errcode='22023',message='INVALID_UNIT_CODE';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception using errcode='22023',message='INVALID_VERSION';
  end if;

  select * into v_unit
  from public.units u
  where u.id=p_unit_id and u.organization_id=p_organization_id;
  if not found then
    raise exception using errcode='P0002',message='UNIT_NOT_FOUND';
  end if;
  if not private.has_property_access(v_unit.property_id,'property.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,
    'unitId',p_unit_id,
    'unitCode',v_code,
    'expectedVersion',p_expected_version
  )::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(concat_ws(
    '|',p_organization_id,v_actor_id,'UpdateUnitLabel',v_key
  ),0));

  select * into v_previous
  from private.idempotency_records r
  where r.organization_id=p_organization_id
    and r.actor_scope='user:'||v_actor_id::text
    and r.route='UpdateUnitLabel'
    and r.idempotency_key=v_key;
  if found then
    if v_previous.request_hash<>v_request_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    end if;
    if v_previous.state='completed' then
      return v_previous.response_body||jsonb_build_object('idempotentReplay',true);
    end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  select * into v_unit from public.units u where u.id=p_unit_id for update;
  if v_unit.archived_at is not null then
    raise exception using errcode='22023',message='UNIT_ARCHIVED';
  end if;
  if v_unit.row_version<>p_expected_version then
    raise exception using errcode='40001',message='UNIT_VERSION_CONFLICT';
  end if;
  -- Labels are how people find a unit, so 101 and "101 " or a1 and A1 are the same label.
  if exists (
    select 1 from public.units other
    where other.property_id=v_unit.property_id and other.id<>v_unit.id
      and lower(trim(other.unit_code))=lower(v_code)
  ) then
    raise exception using errcode='23505',message='UNIT_CODE_TAKEN';
  end if;

  insert into private.idempotency_records(
    organization_id,actor_user_id,actor_scope,route,idempotency_key,request_hash,expires_at
  ) values (
    p_organization_id,v_actor_id,'user:'||v_actor_id::text,'UpdateUnitLabel',v_key,
    v_request_hash,now()+interval '24 hours'
  );

  v_previous_code := v_unit.unit_code;
  v_previous_version := v_unit.row_version;
  v_changed := v_unit.unit_code<>v_code;
  if v_changed then
    update public.units u
    set unit_code=v_code,row_version=u.row_version+1
    where u.id=p_unit_id
    returning * into v_unit;

    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (p_organization_id,v_actor_id,'user','unit.updated','unit',p_unit_id,v_correlation_id,
      jsonb_build_object('unitCode',v_previous_code,'version',v_previous_version),
      jsonb_build_object('unitCode',v_unit.unit_code,'version',v_unit.row_version));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'unit.updated','unit',p_unit_id,v_correlation_id,
      jsonb_build_object('unitId',p_unit_id,'propertyId',v_unit.property_id,'unitCode',v_unit.unit_code,'version',v_unit.row_version));
  end if;

  v_response := jsonb_build_object(
    'unitId',v_unit.id,
    'propertyId',v_unit.property_id,
    'unitCode',v_unit.unit_code,
    'version',v_unit.row_version,
    'changed',v_changed
  );
  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='unit',
      resource_id=p_unit_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_scope='user:'||v_actor_id::text
    and r.route='UpdateUnitLabel' and r.idempotency_key=v_key;
  return v_response;
end;
$$;
revoke all on function public.update_unit_label(uuid,uuid,text,integer,text) from public,anon;
grant execute on function public.update_unit_label(uuid,uuid,text,integer,text) to authenticated;

commit;
