begin;

-- Staff profile photos.
--
-- A staff member uploads their own photo through the same private pipeline as every other file
-- (grant -> signed upload -> finalize -> malware scan); their membership then points at it. No one is
-- given the file until its scan is clean. Inside the workspace every staff member sees colleagues'
-- photos. A resident sees only the staff member assigned to one of their own repair requests: a
-- first name, last initial and photo, nothing else about them.

alter table public.organization_memberships
  add column if not exists profile_photo_document_id uuid,
  add column if not exists profile_photo_updated_at timestamptz;
alter table public.organization_memberships
  add constraint organization_memberships_profile_photo_fk
  foreign key (organization_id,profile_photo_document_id) references public.documents(organization_id,id) on delete restrict;

alter table private.upload_grants drop constraint upload_grants_parent_resource_type_check;
alter table private.upload_grants add constraint upload_grants_parent_resource_type_check
  check (parent_resource_type in ('organization','property','unit','tenancy','work_order','organization_membership'));

-- Body copied from 20261219010000; only the organization_membership branch is new.
create or replace function private.user_can_manage_document_parent(
  target_user uuid,
  target_organization uuid,
  target_resource_type text,
  target_resource_id uuid
)
returns boolean
language plpgsql stable
security definer
set search_path = ''
as $$
declare
  v_property_id uuid;
  v_request_id uuid;
  v_vendor_id uuid;
begin
  if target_resource_type='organization' then
    return target_resource_id=target_organization and exists(
      select 1 from public.organization_memberships m
      join public.role_permissions rp on rp.role_code=m.role_code
      join public.role_definitions rd on rd.code=m.role_code
      where m.organization_id=target_organization and m.user_id=target_user and m.status='active'
        and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
        and rd.organization_wide_allowed
        and not exists(select 1 from public.membership_property_scopes s where s.membership_id=m.id)
        and (rp.permission_code='*' or rp.permission_code='documents.manage')
    );
  elsif target_resource_type='organization_membership' then
    -- A profile photo: only the staff member themself, while their membership is active.
    return exists(
      select 1 from public.organization_memberships m
      where m.id=target_resource_id and m.organization_id=target_organization and m.user_id=target_user
        and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
    );
  elsif target_resource_type='work_order' then
    select w.property_id,w.maintenance_request_id,w.vendor_id into v_property_id,v_request_id,v_vendor_id
    from public.work_orders w
    where w.id=target_resource_id and w.organization_id=target_organization;
    if not found then return false; end if;
    -- Checked for target_user, never the session: finalize_document runs as service_role, where
    -- auth.uid() is null, so the earlier session-based check refused every role without
    -- documents.manage (a maintenance coordinator could not attach completion photos).
    return private.user_has_property_permission(target_user,v_property_id,'maintenance.manage')
      or (v_vendor_id is null and private.user_works_maintenance_request(target_user,v_request_id))
      or private.user_can_manage_document_parent(target_user,target_organization,'property',v_property_id);
  elsif target_resource_type in ('property','unit','tenancy') then
    if target_resource_type='property' then
      v_property_id := target_resource_id;
    elsif target_resource_type='unit' then
      select u.property_id into v_property_id from public.units u
      where u.id=target_resource_id and u.organization_id=target_organization;
      if not found then return false; end if;
    else
      select t.property_id into v_property_id from public.tenancies t
      where t.id=target_resource_id and t.organization_id=target_organization;
      if not found then return false; end if;
      if exists(
        select 1
        from public.tenancies t
        join public.household_members hm on hm.organization_id=t.organization_id and hm.household_id=t.household_id
        join public.user_relationships ur on ur.organization_id=t.organization_id
          and ur.relationship_type='resident_person' and ur.relationship_id=hm.person_id and ur.status='active'
        where t.id=target_resource_id and ur.user_id=target_user
          and t.status in ('scheduled','active','notice_given','move_out_in_progress')
          and hm.starts_on<=current_date and (hm.ends_on is null or hm.ends_on>=current_date)
      ) then return true; end if;
    end if;
    return exists(
      select 1
      from public.properties p
      join public.organization_memberships m on m.organization_id=p.organization_id
      join public.role_permissions rp on rp.role_code=m.role_code
      join public.role_definitions rd on rd.code=m.role_code
      where p.id=v_property_id and p.organization_id=target_organization
        and m.user_id=target_user and m.status='active'
        and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
        and (rp.permission_code='*' or rp.permission_code='documents.manage')
        and (
          exists(select 1 from public.membership_property_scopes s where s.membership_id=m.id and s.property_id=p.id)
          or (rd.organization_wide_allowed and not exists(select 1 from public.membership_property_scopes s2 where s2.membership_id=m.id))
        )
    );
  end if;
  return false;
end;
$$;

-- The scan-clean photo of one membership, or null.
create function private.staff_photo_file(p_membership_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'documentId',d.id,'versionId',v.id,
    'fileName','staff-photo-'||left(d.id::text,8)||case v.mime_type when 'image/png' then '.png' else '.jpg' end,
    'mimeType',v.mime_type,'storageBucket',v.storage_bucket,'storagePath',v.storage_path)
  from public.organization_memberships m
  join public.documents d on d.organization_id=m.organization_id and d.id=m.profile_photo_document_id
  join lateral (
    select dv.id,dv.mime_type,dv.storage_bucket,dv.storage_path,dv.upload_status
    from public.document_versions dv
    where dv.organization_id=d.organization_id and dv.document_id=d.id
    order by dv.version_number desc limit 1
  ) v on true
  where m.id=p_membership_id and d.status='active' and d.document_type='staff_profile_photo'
    and v.upload_status='clean' and v.mime_type in ('image/png','image/jpeg')
$$;
revoke all on function private.staff_photo_file(uuid) from public,anon,authenticated,service_role;

-- What a resident may know about a staff member: first name and last initial, never an email address.
create function private.staff_public_name(p_display_name text)
returns text language sql immutable set search_path='' as $$
  select case
    when p_display_name is null or btrim(p_display_name)='' or position('@' in p_display_name)>0 then null
    else left(split_part(btrim(p_display_name),' ',1),40)
      ||case when array_length(regexp_split_to_array(btrim(p_display_name),'\s+'),1)>1
        then ' '||upper(left((regexp_split_to_array(btrim(p_display_name),'\s+'))[array_length(regexp_split_to_array(btrim(p_display_name),'\s+'),1)],1))||'.'
        else '' end
  end
$$;
revoke all on function private.staff_public_name(text) from public,anon,authenticated,service_role;

create function public.set_staff_profile_photo(
  p_organization_id uuid,p_membership_id uuid,p_document_id uuid,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_membership public.organization_memberships%rowtype;
  v_is_self boolean;
  v_hash text;
  v_existing private.idempotency_records%rowtype;
  v_correlation uuid:=gen_random_uuid();
  v_upload_status text;
  v_response jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_organization_id is null or p_membership_id is null then
    raise exception using errcode='22023',message='INVALID_STAFF_PHOTO';
  end if;
  select * into v_membership from public.organization_memberships m
  where m.organization_id=p_organization_id and m.id=p_membership_id for update;
  if not found then raise exception using errcode='P0002',message='STAFF_MEMBER_NOT_FOUND'; end if;
  v_is_self:=v_membership.user_id=v_actor and v_membership.status='active'
    and v_membership.starts_at<=now() and (v_membership.ends_at is null or v_membership.ends_at>now());
  -- Only the person sets their own photo. Someone who manages the workspace may take one down.
  if not v_is_self and not (p_document_id is null and private.has_org_permission(p_organization_id,'organization.manage')) then
    raise exception using errcode='42501',message='STAFF_PHOTO_SCOPE_DENIED';
  end if;

  v_hash:=encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'membershipId',p_membership_id,'documentId',p_document_id)::text,'UTF8')),'hex');
  select * into v_existing from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='SetStaffProfilePhoto'
    and r.idempotency_key=p_idempotency_key;
  if found then
    if v_existing.request_hash<>v_hash then
      raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT';
    elsif v_existing.state='completed' then
      return v_existing.response_body;
    else
      raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
    end if;
  end if;

  if p_document_id is not null then
    -- A photo this person uploaded for this membership, as a PNG or JPEG. Its scan may still be running.
    select v.upload_status into v_upload_status
    from private.upload_grants g
    join public.documents d on d.organization_id=g.organization_id and d.id=g.document_id
    join lateral (
      select dv.upload_status,dv.mime_type from public.document_versions dv
      where dv.organization_id=d.organization_id and dv.document_id=d.id
      order by dv.version_number desc limit 1
    ) v on true
    where g.organization_id=p_organization_id and g.document_id=p_document_id
      and g.parent_resource_type='organization_membership' and g.parent_resource_id=p_membership_id
      and g.actor_user_id=v_actor and d.document_type='staff_profile_photo' and d.status='active'
      and v.mime_type in ('image/png','image/jpeg');
    if not found then raise exception using errcode='23514',message='STAFF_PHOTO_NOT_USABLE'; end if;
    if v_upload_status not in ('quarantined','scanning','clean') then
      raise exception using errcode='23514',message='STAFF_PHOTO_REJECTED';
    end if;
  end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor,'SetStaffProfilePhoto',p_idempotency_key,v_hash,now()+interval '24 hours');
  update public.organization_memberships
  set profile_photo_document_id=p_document_id,profile_photo_updated_at=now()
  where organization_id=p_organization_id and id=p_membership_id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
  values (p_organization_id,v_actor,'user','staff.profile_photo_changed','organization_membership',p_membership_id,v_correlation,
    jsonb_build_object('documentId',v_membership.profile_photo_document_id),
    jsonb_build_object('documentId',p_document_id,'removedByManager',not v_is_self));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'staff.profile_photo_changed','organization_membership',p_membership_id,v_correlation,
    jsonb_build_object('membershipId',p_membership_id,'documentId',p_document_id));

  v_response:=jsonb_build_object('membershipId',p_membership_id,'documentId',p_document_id,
    'uploadStatus',case when p_document_id is null then null else v_upload_status end);
  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='organization_membership',resource_id=p_membership_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='SetStaffProfilePhoto'
    and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.set_staff_profile_photo(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.set_staff_profile_photo(uuid,uuid,uuid,text) to authenticated;

-- For any active staff member: their own photo's state, and which colleagues have a photo to show.
create function public.get_staff_photos(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_me public.organization_memberships%rowtype;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  select * into v_me from public.organization_memberships m
  where m.organization_id=p_organization_id and m.user_id=v_actor and m.status='active'
    and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
  order by m.created_at limit 1;
  if not found then raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED'; end if;
  return jsonb_build_object(
    'membershipId',v_me.id,
    'photoDocumentId',v_me.profile_photo_document_id,
    'photoUploadStatus',(
      select dv.upload_status from public.document_versions dv
      where dv.organization_id=v_me.organization_id and dv.document_id=v_me.profile_photo_document_id
      order by dv.version_number desc limit 1),
    'publicName',(select private.staff_public_name(p.display_name) from public.profiles p where p.user_id=v_actor),
    'membersWithPhoto',coalesce((
      select jsonb_agg(m.id order by m.id)
      from public.organization_memberships m
      where m.organization_id=p_organization_id and m.profile_photo_document_id is not null
        and m.status in ('invited','active','suspended') and private.staff_photo_file(m.id) is not null),'[]'::jsonb)
  );
end;
$$;
revoke all on function public.get_staff_photos(uuid) from public,anon;
grant execute on function public.get_staff_photos(uuid) to authenticated;

-- Releases the coordinates of one clean staff photo to a colleague in the same workspace, or to a
-- resident with a repair request assigned to that staff member. One answer for every refusal.
create function public.get_staff_photo_file(p_membership_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_organization_id uuid;
  v_file jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  -- A revoked staff member's photo is no longer shown to anyone.
  select m.organization_id into v_organization_id from public.organization_memberships m
  where m.id=p_membership_id and m.status in ('active','suspended');
  v_file:=private.staff_photo_file(p_membership_id);
  if v_organization_id is null or v_file is null or not (
    exists(
      select 1 from public.organization_memberships me
      where me.organization_id=v_organization_id and me.user_id=v_actor and me.status='active'
        and me.starts_at<=now() and (me.ends_at is null or me.ends_at>now()))
    or exists(
      select 1 from public.maintenance_requests mr
      where mr.organization_id=v_organization_id and mr.assigned_membership_id=p_membership_id
        and mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id))
  ) then
    raise exception using errcode='P0002',message='STAFF_PHOTO_NOT_FOUND';
  end if;
  return v_file;
end;
$$;
revoke all on function public.get_staff_photo_file(uuid) from public,anon;
grant execute on function public.get_staff_photo_file(uuid) to authenticated;

-- Body copied from 20261218150000 with the assigned staff member added.
create or replace function public.get_resident_maintenance_detail(p_request_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with scoped_request as (
    select mr.id,mr.organization_id,mr.status,mr.assigned_membership_id
    from public.maintenance_requests mr
    where mr.id=p_request_id and mr.tenancy_id is not null and private.is_resident_for_tenancy(mr.tenancy_id)
  ), current_work_order as (
    select w.status,w.scheduled_start,w.scheduled_end
    from scoped_request mr
    join public.work_orders w on w.organization_id=mr.organization_id and w.maintenance_request_id=mr.id
    where mr.status='scheduled' and w.status<>'canceled'
    order by w.created_at desc,w.id desc limit 1
  ), finished_note as (
    select w.resident_note,w.resident_note_updated_at
    from scoped_request mr
    join public.work_orders w on w.organization_id=mr.organization_id and w.maintenance_request_id=mr.id
    where w.status in ('completed','closed') and w.resident_note is not null
    order by w.completed_at desc nulls last,w.created_at desc,w.id desc limit 1
  ), assigned_staff as (
    select m.id as membership_id,m.role_code,private.staff_public_name(p.display_name) as public_name,
      private.staff_photo_file(m.id) is not null as has_photo
    from scoped_request mr
    join public.organization_memberships m on m.organization_id=mr.organization_id and m.id=mr.assigned_membership_id
    left join public.profiles p on p.user_id=m.user_id
    where mr.status<>'canceled' and m.status in ('active','suspended')
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_build_array(private.resident_maintenance_item(id)) from scoped_request),'[]'::jsonb),
    'scheduledVisit',(
      select jsonb_build_object('start',w.scheduled_start,'end',w.scheduled_end)
      from current_work_order w
      where w.status='scheduled' and w.scheduled_end>w.scheduled_start
    ),
    'latestVisitUpdate',(select public.get_resident_work_order_visit_update(id) from scoped_request),
    'completionNote',(select jsonb_build_object('note',n.resident_note,'updatedAt',n.resident_note_updated_at) from finished_note n),
    'assignedStaff',(
      select jsonb_build_object('membershipId',s.membership_id,'name',s.public_name,'hasPhoto',s.has_photo,
        'role',case when s.role_code='maintenance_technician' then 'technician' else 'coordinator' end)
      from assigned_staff s where s.public_name is not null or s.has_photo)
  )
$$;

commit;
