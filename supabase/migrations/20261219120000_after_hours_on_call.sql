begin;

-- After-hours repairs. Until now a resident could not say "this is an emergency" (the form offered low,
-- medium and high) and an urgent request reached one person by ordinary email, which that person could
-- have switched off. See docs/implementation/PIPELINE_MAP.md.
--
--   * A resident may request 'emergency'. The request starts at official priority 'emergency'; the team
--     can lower it on review.
--   * Managers schedule on-call shifts, for one property or for every property. The shift is what makes
--     a time "after hours": nobody configures business hours.
--   * An emergency pages whoever is on call for that property (else the responsible person) by email,
--     push and text. A page is not a category update, so notification preferences cannot silence it;
--     push and text still need a device and a confirmed, consented number.
--   * Nobody says "I'm on it" and the request is still untriaged after 20 minutes: the notifications
--     cron pages the property's coordinators, managers and admins.

-- 1. Residents may ask for an emergency -----------------------------------------------------------

alter table public.maintenance_requests drop constraint if exists maintenance_requests_priority_requested_check;
alter table public.maintenance_requests add constraint maintenance_requests_priority_requested_check
  check (priority_requested is null or priority_requested in ('low','medium','high','emergency'));

-- Same body as 20260722201220 with 'emergency' accepted, and an emergency starting at official
-- priority 'emergency' instead of 'medium'.
create or replace function public.submit_maintenance_request(
  p_tenancy_id uuid,
  p_category text,
  p_title text,
  p_description text,
  p_priority_requested text,
  p_access_permission text,
  p_preferred_times jsonb,
  p_evidence_document_ids uuid[],
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_tenancy public.tenancies%rowtype;
  v_is_resident boolean;
  v_evidence_ids uuid[] := coalesce(p_evidence_document_ids,array[]::uuid[]);
  v_request_id uuid := gen_random_uuid();
  v_public_reference text;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  select * into v_tenancy from public.tenancies t where t.id=p_tenancy_id;
  if not found then raise exception using errcode='P0002',message='TENANCY_NOT_FOUND'; end if;
  v_is_resident := private.is_resident_for_tenancy(p_tenancy_id);
  if not v_is_resident and not private.has_property_access(v_tenancy.property_id,'maintenance.manage') then
    raise exception using errcode='42501',message='TENANCY_SCOPE_DENIED';
  end if;
  if v_tenancy.status not in ('scheduled','active','notice_given','move_out_in_progress') then
    raise exception using errcode='23514',message='TENANCY_NOT_ACTIVE';
  end if;
  if length(trim(coalesce(p_category,''))) not between 2 and 80
    or length(trim(coalesce(p_title,''))) not between 3 and 160
    or length(trim(coalesce(p_description,''))) not between 10 and 4000
    or (p_priority_requested is not null and p_priority_requested not in ('low','medium','high','emergency'))
    or (p_access_permission is not null and length(trim(p_access_permission)) not between 2 and 500)
  then raise exception using errcode='23514',message='INVALID_MAINTENANCE_REQUEST'; end if;
  if p_preferred_times is null or jsonb_typeof(p_preferred_times)<>'array' or jsonb_array_length(p_preferred_times)>5
    or exists(
      select 1 from jsonb_array_elements(p_preferred_times) slot
      where jsonb_typeof(slot)<>'object' or coalesce(slot->>'start','')='' or coalesce(slot->>'end','')=''
    )
  then raise exception using errcode='23514',message='INVALID_PREFERRED_TIMES'; end if;
  begin
    if exists(
      select 1 from jsonb_array_elements(p_preferred_times) slot
      where (slot->>'start')::timestamptz >= (slot->>'end')::timestamptz
    ) then raise exception using errcode='23514',message='INVALID_PREFERRED_TIMES'; end if;
  exception when invalid_datetime_format or datetime_field_overflow then
    raise exception using errcode='22007',message='INVALID_PREFERRED_TIMES';
  end;
  if cardinality(v_evidence_ids)>5 or cardinality(v_evidence_ids)<>(select count(distinct id) from unnest(v_evidence_ids) id) then
    raise exception using errcode='23514',message='INVALID_EVIDENCE';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'tenancyId',p_tenancy_id,'category',trim(p_category),'title',trim(p_title),'description',trim(p_description),
    'priorityRequested',p_priority_requested,'accessPermission',nullif(trim(coalesce(p_access_permission,'')),''),
    'preferredTimes',p_preferred_times,'evidenceDocumentIds',to_jsonb(v_evidence_ids)
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=v_tenancy.organization_id and r.actor_user_id=v_actor_id
    and r.route='SubmitMaintenanceRequest' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if v_is_resident then
    perform pg_advisory_xact_lock(hashtextextended(v_actor_id::text,0));
    if (select count(*) from public.maintenance_requests mr where mr.reported_by_user_id=v_actor_id and mr.created_at>now()-interval '24 hours')>=10 then
      raise exception using errcode='P0001',message='MAINTENANCE_RATE_LIMITED';
    end if;
  end if;

  perform 1 from public.documents d where d.id=any(v_evidence_ids) order by d.id for update;
  if cardinality(v_evidence_ids)<>(
    select count(distinct d.id)
    from public.documents d join public.document_versions dv on dv.document_id=d.id and dv.organization_id=d.organization_id
    where d.id=any(v_evidence_ids) and d.organization_id=v_tenancy.organization_id
      and d.property_id=v_tenancy.property_id and d.unit_id=v_tenancy.unit_id and d.tenancy_id=v_tenancy.id
      and d.document_type='maintenance_evidence' and d.status='active'
      and dv.mime_type in ('image/png','image/jpeg') and dv.upload_status in ('quarantined','scanning','clean')
  ) then raise exception using errcode='23514',message='EVIDENCE_NOT_AVAILABLE'; end if;

  v_public_reference := 'MR-'||upper(substr(replace(v_request_id::text,'-',''),1,12));
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (v_tenancy.organization_id,v_actor_id,'SubmitMaintenanceRequest',p_idempotency_key,v_request_hash,now()+interval '24 hours');
  insert into public.maintenance_requests(
    id,organization_id,property_id,unit_id,tenancy_id,reported_by_user_id,public_reference,
    category,title,description,priority_requested,priority,status,access_permission,preferred_times
  ) values (
    v_request_id,v_tenancy.organization_id,v_tenancy.property_id,v_tenancy.unit_id,v_tenancy.id,v_actor_id,v_public_reference,
    trim(p_category),trim(p_title),trim(p_description),p_priority_requested,
    case when p_priority_requested='emergency' then 'emergency' else 'medium' end::public.maintenance_priority,
    'new',nullif(trim(coalesce(p_access_permission,'')),''),p_preferred_times
  );
  insert into private.maintenance_request_evidence(organization_id,maintenance_request_id,document_id)
  select v_tenancy.organization_id,v_request_id,id from unnest(v_evidence_ids) id;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (v_tenancy.organization_id,v_actor_id,'user','maintenance_request.submitted','maintenance_request',v_request_id,v_correlation_id,
    jsonb_build_object('publicReference',v_public_reference,'residentVisibleStatus','submitted','evidenceCount',cardinality(v_evidence_ids)));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload) values
    (v_tenancy.organization_id,'maintenance_request.submitted','maintenance_request',v_request_id,v_correlation_id,
      jsonb_build_object('requestId',v_request_id,'propertyId',v_tenancy.property_id,'unitId',v_tenancy.unit_id,'residentVisibleStatus','submitted')),
    (v_tenancy.organization_id,'notification.requested','maintenance_request',v_request_id,v_correlation_id,
      jsonb_build_object('templateCode','maintenance_request_submitted_operator','requestId',v_request_id,'propertyId',v_tenancy.property_id));

  v_response := jsonb_build_object('maintenanceRequestId',v_request_id,'publicReference',v_public_reference,'status','new');
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='maintenance_request',resource_id=v_request_id,completed_at=now()
  where r.organization_id=v_tenancy.organization_id and r.actor_user_id=v_actor_id
    and r.route='SubmitMaintenanceRequest' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.submit_maintenance_request(uuid,text,text,text,text,text,jsonb,uuid[],text) from public,anon;
grant execute on function public.submit_maintenance_request(uuid,text,text,text,text,text,jsonb,uuid[],text) to authenticated;

-- 2. On-call shifts and pages ---------------------------------------------------------------------

create table private.maintenance_on_call_shifts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  membership_id uuid not null,
  property_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  canceled_at timestamptz,
  canceled_by uuid references auth.users(id) on delete restrict,
  check (ends_at>starts_at and ends_at-starts_at<=interval '14 days'),
  foreign key (organization_id,membership_id) references public.organization_memberships(organization_id,id) on delete restrict,
  foreign key (organization_id,property_id) references public.properties(organization_id,id) on delete restrict
);
create index maintenance_on_call_shifts_window_idx
  on private.maintenance_on_call_shifts(organization_id,ends_at,starts_at) where canceled_at is null;
revoke all on private.maintenance_on_call_shifts from public,anon,authenticated;

create table private.maintenance_pages (
  maintenance_request_id uuid primary key references public.maintenance_requests(id) on delete restrict,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  paged_user_ids uuid[] not null default '{}',
  on_call boolean not null default false,
  paged_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid references auth.users(id) on delete restrict,
  escalated_at timestamptz,
  escalated_user_ids uuid[] not null default '{}'
);
create index maintenance_pages_open_idx on private.maintenance_pages(paged_at)
  where acknowledged_at is null and escalated_at is null;
revoke all on private.maintenance_pages from public,anon,authenticated;

-- Who is on call for a property now: a shift for that property wins over a shift for every property,
-- and either counts only while the person may still take requests at that property.
create function private.on_call_candidates(p_org uuid,p_property uuid)
returns table(membership_id uuid,user_id uuid,display_name text,locale text)
language sql stable security definer set search_path = ''
as $$
  with live as (
    select s.membership_id,s.property_id,s.starts_at
    from private.maintenance_on_call_shifts s
    where s.organization_id=p_org and s.canceled_at is null and s.starts_at<=now() and s.ends_at>now()
      and (s.property_id=p_property or s.property_id is null)
  ), ranked as (
    select l.membership_id,min(case when l.property_id is null then 2 else 1 end) as tier,max(l.starts_at) as starts_at
    from live l group by l.membership_id
  )
  select c.membership_id,c.user_id,c.display_name,c.locale
  from ranked r
  join private.maintenance_assignee_candidates(p_org,p_property) c on c.membership_id=r.membership_id
  where r.tier=(select min(r2.tier) from ranked r2
    join private.maintenance_assignee_candidates(p_org,p_property) c2 on c2.membership_id=r2.membership_id)
  order by r.starts_at desc,c.membership_id
  limit 3
$$;
revoke all on function private.on_call_candidates(uuid,uuid) from public,anon,authenticated,service_role;

-- One page to one person: an email that preferences cannot switch off, plus a push and a text when the
-- person has a device or a confirmed, consented number. The template has no category on purpose.
create function private.page_maintenance_user(
  p_org uuid,p_request uuid,p_user uuid,p_locale text,p_stage text,p_payload jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_key text := 'page:'||p_request::text||':'||p_user::text||':'||p_stage;
  v_locale text := private.notification_locale(p_locale);
begin
  insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
  values (p_org,'urgent_repair_page',v_locale,'email',p_user,p_payload,v_key)
  on conflict (channel,idempotency_key) do nothing;
  if exists(select 1 from private.push_subscriptions s where s.user_id=p_user and s.revoked_at is null) then
    insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
    values (p_org,'urgent_repair_page',v_locale,'push',p_user,p_payload,v_key)
    on conflict (channel,idempotency_key) do nothing;
  end if;
  if private.is_textable_user(p_user) then
    insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
    values (p_org,'urgent_repair_page',v_locale,'sms',p_user,p_payload,v_key)
    on conflict (channel,idempotency_key) do nothing;
  end if;
end;
$$;
revoke all on function private.page_maintenance_user(uuid,uuid,uuid,text,text,jsonb) from public,anon,authenticated,service_role;

create function private.maintenance_page_payload(p_request uuid,p_stage text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('requestId',mr.id,'publicReference',mr.public_reference,'title',mr.title,
    'category',mr.category,'propertyName',p.name,'unitCode',u.unit_code,'priorityRequested',mr.priority_requested,
    'stage',p_stage,'reportedAt',mr.created_at,'timeZone',p.time_zone)
  from public.maintenance_requests mr
  join public.properties p on p.organization_id=mr.organization_id and p.id=mr.property_id
  join public.units u on u.organization_id=mr.organization_id and u.id=mr.unit_id
  where mr.id=p_request
$$;
revoke all on function private.maintenance_page_payload(uuid,text) from public,anon,authenticated,service_role;

-- Coordinators, managers and admins who may take requests at the property, for an escalation.
create function private.maintenance_backup_users(p_org uuid,p_property uuid)
returns table(user_id uuid,locale text)
language sql stable security definer set search_path = ''
as $$
  select distinct on (c.user_id) c.user_id,c.locale
  from private.maintenance_assignee_candidates(p_org,p_property) c
  where c.role_code in ('maintenance_coordinator','property_manager','org_admin','org_owner')
  order by c.user_id,c.rank
$$;
revoke all on function private.maintenance_backup_users(uuid,uuid) from public,anon,authenticated,service_role;

-- Runs after queue_operational_notifications (trigger names fire in alphabetical order), so the daytime
-- responsible person's ordinary "new request" mail is already queued before an on-call person takes over.
create function private.route_emergency_repair_page()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_request record;
  v_on_call record;
  v_on_call_ids uuid[] := '{}';
  v_users uuid[] := '{}';
  v_user record;
  v_payload jsonb;
  v_recent integer;
  v_actor_handles boolean := false;
begin
  if new.event_type<>'maintenance_request.submitted' then return null; end if;
  select mr.id,mr.organization_id,mr.property_id,mr.priority_requested,mr.reported_by_user_id,mr.tenancy_id,
    mr.assigned_membership_id,m.user_id as assignee_user_id,pr.locale as assignee_locale
  into v_request
  from public.maintenance_requests mr
  left join public.organization_memberships m on m.organization_id=mr.organization_id and m.id=mr.assigned_membership_id
    and m.status='active' and (m.ends_at is null or m.ends_at>now())
  left join public.profiles pr on pr.user_id=m.user_id and pr.status='active'
  where mr.organization_id=new.organization_id and mr.id=new.aggregate_id;
  if not found or v_request.priority_requested is distinct from 'emergency' then return null; end if;

  begin
    -- A resident who has already raised three emergencies today still gets their request recorded at
    -- emergency priority; it waits for the team instead of waking someone again.
    select count(*) into v_recent from private.maintenance_pages pg
    join public.maintenance_requests mr on mr.id=pg.maintenance_request_id
    where mr.tenancy_id is not distinct from v_request.tenancy_id
      and mr.reported_by_user_id is not distinct from v_request.reported_by_user_id
      and pg.paged_at>now()-interval '24 hours';
    if v_recent>=3 then return null; end if;

    v_payload := private.maintenance_page_payload(v_request.id,'paged');
    for v_on_call in select * from private.on_call_candidates(v_request.organization_id,v_request.property_id) loop
      v_on_call_ids := v_on_call_ids||v_on_call.membership_id;
      if v_on_call.user_id = v_actor then v_actor_handles := true; end if;
      if v_on_call.user_id is distinct from v_actor then
        perform private.page_maintenance_user(v_request.organization_id,v_request.id,v_on_call.user_id,v_on_call.locale,'paged',v_payload);
        v_users := v_users||v_on_call.user_id;
      end if;
    end loop;

    if cardinality(v_on_call_ids)>0 then
      -- The first person on call owns the emergency until the team hands it back.
      if v_request.assigned_membership_id is distinct from v_on_call_ids[1] then
        update public.maintenance_requests set assigned_membership_id=v_on_call_ids[1],assigned_at=now(),updated_at=now()
        where id=v_request.id;
        insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
        values (v_request.organization_id,'system','maintenance_request.assigned','maintenance_request',v_request.id,new.correlation_id,
          jsonb_build_object('assignedMembershipId',v_request.assigned_membership_id),
          jsonb_build_object('assignedMembershipId',v_on_call_ids[1],'reason','on_call'));
      end if;
    elsif v_request.assignee_user_id is not null and v_request.assignee_user_id is distinct from v_actor then
      perform private.page_maintenance_user(v_request.organization_id,v_request.id,v_request.assignee_user_id,
        v_request.assignee_locale,'paged',v_payload);
      v_users := v_users||v_request.assignee_user_id;
    end if;

    -- The person who would be paged filed it themselves (staff on call entering a phoned-in emergency).
    if cardinality(v_on_call_ids)=0 and v_request.assignee_user_id = v_actor then v_actor_handles := true; end if;

    -- Nobody to page: go straight to the backups rather than wait out the escalation window.
    if cardinality(v_users)=0 and not v_actor_handles then
      for v_user in select * from private.maintenance_backup_users(v_request.organization_id,v_request.property_id)
        where user_id is distinct from v_actor loop
        perform private.page_maintenance_user(v_request.organization_id,v_request.id,v_user.user_id,v_user.locale,'paged',v_payload);
        v_users := v_users||v_user.user_id;
      end loop;
    end if;

    insert into private.maintenance_pages(maintenance_request_id,organization_id,paged_user_ids,on_call,
      acknowledged_at,acknowledged_by,escalated_at,escalated_user_ids)
    values (v_request.id,v_request.organization_id,v_users,cardinality(v_on_call_ids)>0,
      case when v_actor_handles then now() end,case when v_actor_handles then v_actor end,
      -- Backups were already paged above, so there is nobody further to escalate to.
      case when cardinality(v_on_call_ids)=0 and v_request.assignee_user_id is null then now() end,'{}')
    on conflict (maintenance_request_id) do nothing;
    insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (v_request.organization_id,'system','maintenance_page.sent','maintenance_request',v_request.id,new.correlation_id,
      jsonb_build_object('pagedUserCount',cardinality(v_users),'onCall',cardinality(v_on_call_ids)>0));
  exception when others then
    -- Paging must never cost a resident their emergency report. Record the failure where staff can see it.
    insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (v_request.organization_id,'system','maintenance_page.failed','maintenance_request',v_request.id,new.correlation_id,
      jsonb_build_object('sqlstate',sqlstate));
  end;
  return null;
end;
$$;
revoke all on function private.route_emergency_repair_page() from public,anon,authenticated,service_role;
create trigger route_emergency_repair_page after insert on private.outbox_events
  for each row execute function private.route_emergency_repair_page();

-- 3. Commands ---------------------------------------------------------------------------------------

create function public.schedule_on_call_shift(
  p_organization_id uuid,p_membership_id uuid,p_property_id uuid,p_starts_at timestamptz,p_ends_at timestamptz,
  p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_shift_id uuid := gen_random_uuid();
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation uuid := gen_random_uuid();
  v_eligible boolean;
  v_response jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_organization_id is null or p_membership_id is null or p_starts_at is null or p_ends_at is null then
    raise exception using errcode='23514',message='INVALID_ON_CALL_SHIFT';
  end if;
  if p_ends_at<=p_starts_at or p_ends_at-p_starts_at>interval '14 days' then
    raise exception using errcode='23514',message='ON_CALL_SHIFT_LENGTH_INVALID';
  end if;
  if p_ends_at<=now() or p_starts_at>now()+interval '120 days' then
    raise exception using errcode='23514',message='ON_CALL_SHIFT_WINDOW_INVALID';
  end if;
  if p_property_id is not null then
    perform 1 from public.properties p where p.organization_id=p_organization_id and p.id=p_property_id;
    if not found then raise exception using errcode='P0002',message='PROPERTY_NOT_FOUND'; end if;
    if not private.has_property_access(p_property_id,'maintenance.manage') then
      raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
    end if;
  elsif not private.has_unscoped_org_permission(p_organization_id,'maintenance.manage') then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;

  v_hash := encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,'membershipId',p_membership_id,
    'propertyId',p_property_id,'startsAt',p_starts_at,'endsAt',p_ends_at)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='ScheduleOnCallShift'
    and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  -- The person must be able to take requests: at that property, or at some property for an all-properties shift.
  if p_property_id is not null then
    v_eligible := exists(select 1 from private.maintenance_assignee_candidates(p_organization_id,p_property_id) c
      where c.membership_id=p_membership_id);
  else
    v_eligible := exists(select 1 from public.organization_memberships m
      join public.profiles pr on pr.user_id=m.user_id and pr.status='active'
      where m.organization_id=p_organization_id and m.id=p_membership_id and m.status='active'
        and (m.ends_at is null or m.ends_at>now())
        and exists(select 1 from public.role_permissions rp where rp.role_code=m.role_code
          and rp.permission_code in ('*','maintenance.manage','maintenance.work')));
  end if;
  if not v_eligible then raise exception using errcode='23514',message='ON_CALL_MEMBER_NOT_ELIGIBLE'; end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor,'ScheduleOnCallShift',p_idempotency_key,v_hash,now()+interval '24 hours');
  insert into private.maintenance_on_call_shifts(id,organization_id,membership_id,property_id,starts_at,ends_at,created_by)
  values (v_shift_id,p_organization_id,p_membership_id,p_property_id,p_starts_at,p_ends_at,v_actor);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor,'user','on_call_shift.scheduled','on_call_shift',v_shift_id,v_correlation,
    jsonb_build_object('membershipId',p_membership_id,'propertyId',p_property_id,'startsAt',p_starts_at,'endsAt',p_ends_at));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'on_call_shift.scheduled','on_call_shift',v_shift_id,v_correlation,
    jsonb_build_object('shiftId',v_shift_id,'membershipId',p_membership_id,'propertyId',p_property_id));

  v_response := jsonb_build_object('shiftId',v_shift_id,'startsAt',p_starts_at,'endsAt',p_ends_at);
  update private.idempotency_records r set state='completed',response_status=201,response_body=v_response,
    resource_type='on_call_shift',resource_id=v_shift_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='ScheduleOnCallShift'
    and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.schedule_on_call_shift(uuid,uuid,uuid,timestamptz,timestamptz,text) from public,anon;
grant execute on function public.schedule_on_call_shift(uuid,uuid,uuid,timestamptz,timestamptz,text) to authenticated;

create function public.cancel_on_call_shift(p_organization_id uuid,p_shift_id uuid,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_shift private.maintenance_on_call_shifts%rowtype;
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  select * into v_shift from private.maintenance_on_call_shifts s
  where s.organization_id=p_organization_id and s.id=p_shift_id for update;
  if not found then raise exception using errcode='P0002',message='ON_CALL_SHIFT_NOT_FOUND'; end if;
  if (v_shift.property_id is not null and not private.has_property_access(v_shift.property_id,'maintenance.manage'))
    or (v_shift.property_id is null and not private.has_unscoped_org_permission(p_organization_id,'maintenance.manage')) then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_hash := encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,'shiftId',p_shift_id)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='CancelOnCallShift'
    and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;
  if v_shift.canceled_at is not null or v_shift.ends_at<=now() then
    raise exception using errcode='23514',message='ON_CALL_SHIFT_ALREADY_ENDED';
  end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor,'CancelOnCallShift',p_idempotency_key,v_hash,now()+interval '24 hours');
  update private.maintenance_on_call_shifts set canceled_at=now(),canceled_by=v_actor where id=p_shift_id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
  values (p_organization_id,v_actor,'user','on_call_shift.canceled','on_call_shift',p_shift_id,v_correlation,
    jsonb_build_object('membershipId',v_shift.membership_id,'startsAt',v_shift.starts_at,'endsAt',v_shift.ends_at),
    jsonb_build_object('canceled',true));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'on_call_shift.canceled','on_call_shift',p_shift_id,v_correlation,jsonb_build_object('shiftId',p_shift_id));

  v_response := jsonb_build_object('shiftId',p_shift_id,'canceled',true);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='on_call_shift',resource_id=p_shift_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='CancelOnCallShift'
    and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.cancel_on_call_shift(uuid,uuid,text) from public,anon;
grant execute on function public.cancel_on_call_shift(uuid,uuid,text) to authenticated;

-- "I'm on it": stops the escalation. Anyone who may manage the request, or the technician working it.
create function public.acknowledge_maintenance_page(
  p_organization_id uuid,p_maintenance_request_id uuid,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_property uuid;
  v_page private.maintenance_pages%rowtype;
  v_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  select mr.property_id into v_property from public.maintenance_requests mr
  where mr.organization_id=p_organization_id and mr.id=p_maintenance_request_id;
  if not found then raise exception using errcode='P0002',message='MAINTENANCE_REQUEST_NOT_FOUND'; end if;
  if not private.has_property_access(v_property,'maintenance.manage')
    and not private.can_work_maintenance_request(p_maintenance_request_id) then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_hash := encode(sha256(convert_to(jsonb_build_object('organizationId',p_organization_id,
    'maintenanceRequestId',p_maintenance_request_id)::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='AcknowledgeMaintenancePage'
    and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;
  select * into v_page from private.maintenance_pages pg
  where pg.organization_id=p_organization_id and pg.maintenance_request_id=p_maintenance_request_id for update;
  if not found then raise exception using errcode='P0002',message='MAINTENANCE_PAGE_NOT_FOUND'; end if;
  if v_page.acknowledged_at is not null then
    raise exception using errcode='23514',message='MAINTENANCE_PAGE_ALREADY_ACKNOWLEDGED';
  end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor,'AcknowledgeMaintenancePage',p_idempotency_key,v_hash,now()+interval '24 hours');
  update private.maintenance_pages set acknowledged_at=now(),acknowledged_by=v_actor
  where maintenance_request_id=p_maintenance_request_id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor,'user','maintenance_page.acknowledged','maintenance_request',p_maintenance_request_id,v_correlation,
    jsonb_build_object('pagedAt',v_page.paged_at));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'maintenance_page.acknowledged','maintenance_request',p_maintenance_request_id,v_correlation,
    jsonb_build_object('requestId',p_maintenance_request_id));

  v_response := jsonb_build_object('maintenanceRequestId',p_maintenance_request_id,'acknowledged',true);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='maintenance_request',resource_id=p_maintenance_request_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='AcknowledgeMaintenancePage'
    and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.acknowledge_maintenance_page(uuid,uuid,text) from public,anon;
grant execute on function public.acknowledge_maintenance_page(uuid,uuid,text) to authenticated;

-- 4. Escalation (notifications cron, every 10 minutes) ----------------------------------------------

create function public.escalate_maintenance_pages(p_after_minutes integer default 20,p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_page record;
  v_user record;
  v_payload jsonb;
  v_escalated integer := 0;
  v_users uuid[];
begin
  if p_after_minutes is null or p_after_minutes not between 5 and 240 or p_limit is null or p_limit not between 1 and 200 then
    raise exception using errcode='22023',message='INVALID_ESCALATION_WINDOW';
  end if;
  for v_page in
    select pg.maintenance_request_id,pg.organization_id,pg.paged_user_ids,mr.property_id
    from private.maintenance_pages pg
    join public.maintenance_requests mr on mr.id=pg.maintenance_request_id
    where pg.acknowledged_at is null and pg.escalated_at is null
      and pg.paged_at<=now()-make_interval(mins=>p_after_minutes)
      and mr.status='new'
    order by pg.paged_at
    limit p_limit
    for update of pg skip locked
  loop
    v_users := '{}';
    v_payload := private.maintenance_page_payload(v_page.maintenance_request_id,'escalated');
    for v_user in select * from private.maintenance_backup_users(v_page.organization_id,v_page.property_id)
      where not (user_id = any(v_page.paged_user_ids)) loop
      perform private.page_maintenance_user(v_page.organization_id,v_page.maintenance_request_id,v_user.user_id,
        v_user.locale,'escalated',v_payload);
      v_users := v_users||v_user.user_id;
    end loop;
    update private.maintenance_pages set escalated_at=now(),escalated_user_ids=v_users
    where maintenance_request_id=v_page.maintenance_request_id;
    insert into audit.audit_events(organization_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values (v_page.organization_id,'system','maintenance_page.escalated','maintenance_request',v_page.maintenance_request_id,
      gen_random_uuid(),jsonb_build_object('pagedUserCount',cardinality(v_users)));
    v_escalated := v_escalated+1;
  end loop;
  return jsonb_build_object('escalated',v_escalated);
end;
$$;
revoke all on function public.escalate_maintenance_pages(integer,integer) from public,anon,authenticated;
grant execute on function public.escalate_maintenance_pages(integer,integer) to service_role;

-- 5. Reads ----------------------------------------------------------------------------------------

create function public.get_maintenance_page(p_organization_id uuid,p_maintenance_request_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_property uuid;
  v_page private.maintenance_pages%rowtype;
begin
  if auth.uid() is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  select mr.property_id into v_property from public.maintenance_requests mr
  where mr.organization_id=p_organization_id and mr.id=p_maintenance_request_id;
  if not found then raise exception using errcode='P0002',message='MAINTENANCE_REQUEST_NOT_FOUND'; end if;
  if not (private.has_property_access(v_property,'maintenance.read') or private.has_property_access(v_property,'maintenance.manage')
    or private.can_work_maintenance_request(p_maintenance_request_id)) then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  select * into v_page from private.maintenance_pages pg where pg.maintenance_request_id=p_maintenance_request_id;
  if not found then return jsonb_build_object('paged',false); end if;
  return jsonb_build_object(
    'paged',true,'onCall',v_page.on_call,'pagedAt',v_page.paged_at,
    'pagedNames',coalesce((select jsonb_agg(coalesce(nullif(btrim(p.display_name),''),'Team member') order by p.display_name)
      from public.profiles p where p.user_id=any(v_page.paged_user_ids)),'[]'::jsonb),
    'acknowledgedAt',v_page.acknowledged_at,
    'acknowledgedBy',(select coalesce(nullif(btrim(p.display_name),''),'Team member') from public.profiles p where p.user_id=v_page.acknowledged_by),
    'escalatedAt',v_page.escalated_at,
    'escalatedCount',cardinality(v_page.escalated_user_ids));
end;
$$;
revoke all on function public.get_maintenance_page(uuid,uuid) from public,anon;
grant execute on function public.get_maintenance_page(uuid,uuid) to authenticated;

-- The on-call schedule: shifts that have not ended, for properties the caller can see, plus who may be
-- put on call and where, when the caller may schedule.
create function public.list_on_call_shifts(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_can_manage_all boolean;
begin
  if auth.uid() is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if not (private.has_org_permission(p_organization_id,'maintenance.read') or private.has_org_permission(p_organization_id,'maintenance.manage')
    or private.has_org_permission(p_organization_id,'maintenance.work')) then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  v_can_manage_all := private.has_unscoped_org_permission(p_organization_id,'maintenance.manage');
  return jsonb_build_object(
    'timeZone',(select o.default_time_zone from public.organizations o where o.id=p_organization_id),
    'canScheduleAllProperties',v_can_manage_all,
    'shifts',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',s.id,'membershipId',s.membership_id,
        'name',coalesce(nullif(btrim(pr.display_name),''),'Team member'),'roleCode',m.role_code,
        'propertyId',s.property_id,'propertyName',p.name,'startsAt',s.starts_at,'endsAt',s.ends_at,
        'onCallNow',s.starts_at<=now(),
        'canCancel',case when s.property_id is null then v_can_manage_all
          else private.has_property_access(s.property_id,'maintenance.manage') end)
        order by s.starts_at,s.id)
      from private.maintenance_on_call_shifts s
      join public.organization_memberships m on m.organization_id=s.organization_id and m.id=s.membership_id
      join public.profiles pr on pr.user_id=m.user_id
      left join public.properties p on p.organization_id=s.organization_id and p.id=s.property_id
      where s.organization_id=p_organization_id and s.canceled_at is null and s.ends_at>now()
        and (s.property_id is null or private.has_property_access(s.property_id,'maintenance.read')
          or private.has_property_access(s.property_id,'maintenance.manage')
          or private.has_property_access(s.property_id,'maintenance.work'))),'[]'::jsonb),
    'people',coalesce((
      select jsonb_agg(jsonb_build_object('membershipId',m.id,
        'name',coalesce(nullif(btrim(pr.display_name),''),'Team member'),'roleCode',m.role_code)
        order by pr.display_name,m.id)
      from public.organization_memberships m
      join public.profiles pr on pr.user_id=m.user_id and pr.status='active'
      where m.organization_id=p_organization_id and m.status='active' and (m.ends_at is null or m.ends_at>now())
        and exists(select 1 from public.role_permissions rp where rp.role_code=m.role_code
          and rp.permission_code in ('*','maintenance.manage','maintenance.work'))
        and (v_can_manage_all or exists(select 1 from public.properties p2 where p2.organization_id=p_organization_id
          and private.has_property_access(p2.id,'maintenance.manage')))),'[]'::jsonb),
    'properties',coalesce((
      select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name) order by p.name,p.id)
      from public.properties p
      where p.organization_id=p_organization_id and private.has_property_access(p.id,'maintenance.manage')),'[]'::jsonb));
end;
$$;
revoke all on function public.list_on_call_shifts(uuid) from public,anon;
grant execute on function public.list_on_call_shifts(uuid) to authenticated;

commit;
