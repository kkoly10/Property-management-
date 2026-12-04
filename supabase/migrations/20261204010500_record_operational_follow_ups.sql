begin;

-- Assignment supports a canonical work order, relationship conversation, or prospect case.
-- It never grants access and has no competing work-order or conversation status.
create table private.operational_follow_ups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  work_order_id uuid,
  conversation_id uuid,
  inquiry_id uuid,
  tour_id uuid,
  assignee_membership_id uuid,
  due_on date,
  waiting_reason text check (waiting_reason in ('resident','owner','vendor','staff','provider','other')),
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  check (num_nonnulls(work_order_id,conversation_id,inquiry_id,tour_id) = 1),
  foreign key (organization_id,work_order_id) references public.work_orders(organization_id,id) on delete restrict,
  foreign key (organization_id,conversation_id) references public.conversations(organization_id,id) on delete restrict,
  foreign key (organization_id,inquiry_id) references public.rental_inquiries(organization_id,id) on delete cascade,
  foreign key (organization_id,tour_id) references public.rental_tour_requests(organization_id,id) on delete cascade,
  foreign key (organization_id,assignee_membership_id) references public.organization_memberships(organization_id,id) on delete restrict
);
create unique index operational_follow_ups_work_order_unique on private.operational_follow_ups(work_order_id)
  where work_order_id is not null;
create unique index operational_follow_ups_conversation_unique on private.operational_follow_ups(conversation_id)
  where conversation_id is not null;
create unique index operational_follow_ups_inquiry_unique on private.operational_follow_ups(inquiry_id)
  where inquiry_id is not null;
create unique index operational_follow_ups_tour_unique on private.operational_follow_ups(tour_id)
  where tour_id is not null;
create index operational_follow_ups_assignee_idx
  on private.operational_follow_ups(organization_id,assignee_membership_id)
  where assignee_membership_id is not null;
alter table private.operational_follow_ups enable row level security;
revoke all on table private.operational_follow_ups from public,anon,authenticated,service_role;

create view private.operational_follow_up_subjects as
  select 'work_order'::text as kind,w.id as resource_id,w.organization_id,w.property_id,
    array['maintenance.manage'] as permission_codes,w.status not in ('closed','canceled') as is_open,
    w.public_reference as label,w.maintenance_request_id as request_id,null::uuid as unit_id
  from public.work_orders w
  union all
  select 'conversation',c.id,c.organization_id,c.property_id,
    array[case c.conversation_type when 'operator_resident' then 'resident.manage' else 'owner.manage' end],
    c.status='open',coalesce(c.subject,'Conversation'),null::uuid,null::uuid
  from public.conversations c
  where c.conversation_type in ('operator_resident','operator_owner')
  union all
  select 'inquiry',i.id,i.organization_id,i.property_id,array['lease.manage','property.manage'],
    i.status='open',i.public_reference,null::uuid,i.unit_id
  from public.rental_inquiries i where i.verified_at is not null
  union all
  select 'tour',t.id,t.organization_id,t.property_id,array['lease.manage','property.manage'],
    t.cancelled_at is null,t.public_reference,null::uuid,t.unit_id
  from public.rental_tour_requests t where t.verified_at is not null;
revoke all on private.operational_follow_up_subjects from public,anon,authenticated,service_role;

create function private.can_manage_operational_follow_up(p_property_id uuid,p_permission_codes text[])
returns boolean
language sql stable
set search_path=''
as $$
  select exists (select 1 from unnest(p_permission_codes) code
    where private.has_property_access(p_property_id,code));
$$;
revoke all on function private.can_manage_operational_follow_up(uuid,text[]) from public,anon,authenticated,service_role;

create function private.operational_follow_up_candidates(
  p_organization_id uuid,p_property_id uuid,p_permission_codes text[]
)
returns table(membership_id uuid, label text, is_current_user boolean)
language sql stable
set search_path=''
as $$
  select m.id,coalesce(nullif(trim(profile.display_name),''),rd.display_name),
    m.user_id=(select auth.uid())
  from public.organization_memberships m
  join public.role_definitions rd on rd.code=m.role_code
  left join public.profiles profile on profile.user_id=m.user_id
  where m.organization_id=p_organization_id and m.status='active'
    and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
    and exists (
      select 1 from public.role_permissions rp
      where rp.role_code=m.role_code and rp.permission_code=any(array_prepend('*',p_permission_codes))
    )
    and (
      exists (select 1 from public.membership_property_scopes s
        where s.membership_id=m.id and s.property_id=p_property_id)
      or (rd.organization_wide_allowed and not exists (
        select 1 from public.membership_property_scopes s where s.membership_id=m.id
      ))
    );
$$;
revoke all on function private.operational_follow_up_candidates(uuid,uuid,text[]) from public,anon,authenticated,service_role;

create function private.default_operational_follow_up_assignee(
  p_organization_id uuid,p_property_id uuid,p_permission_codes text[]
)
returns uuid
language sql stable
set search_path=''
as $$
  select case when count(*)=1 then (array_agg(c.membership_id))[1] end
  from private.operational_follow_up_candidates(p_organization_id,p_property_id,p_permission_codes) c
  join public.organization_memberships m on m.id=c.membership_id and m.role_code='org_owner'
  join public.organizations o on o.id=m.organization_id and o.customer_path='self_managing';
$$;
revoke all on function private.default_operational_follow_up_assignee(uuid,uuid,text[]) from public,anon,authenticated,service_role;

create function public.get_operational_follow_up(p_organization_id uuid,p_kind text,p_resource_id uuid)
returns jsonb
language plpgsql security definer
set search_path=''
as $$
declare
  v_subject private.operational_follow_up_subjects%rowtype;
  v_item private.operational_follow_ups%rowtype;
  v_candidates jsonb;
  v_assignee uuid;
begin
  perform private.enter_organization_context(p_organization_id);
  select * into v_subject from private.operational_follow_up_subjects s
    where s.organization_id=p_organization_id and s.kind=p_kind and s.resource_id=p_resource_id
      and private.can_manage_operational_follow_up(s.property_id,s.permission_codes);
  if not found then raise exception using errcode='P0002',message='FOLLOW_UP_NOT_FOUND'; end if;

  select * into v_item from private.operational_follow_ups f where f.organization_id=p_organization_id
    and (case p_kind when 'work_order' then f.work_order_id when 'conversation' then f.conversation_id
      when 'inquiry' then f.inquiry_id when 'tour' then f.tour_id end)=p_resource_id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'membershipId',c.membership_id,'label',c.label,'isCurrentUser',c.is_current_user
  ) order by c.is_current_user desc,c.label,c.membership_id),'[]'::jsonb),
    (array_agg(c.membership_id) filter (where c.membership_id=v_item.assignee_membership_id))[1]
  into v_candidates,v_assignee
  from private.operational_follow_up_candidates(p_organization_id,v_subject.property_id,v_subject.permission_codes) c;
  if v_item.id is null then
    v_assignee := private.default_operational_follow_up_assignee(p_organization_id,v_subject.property_id,v_subject.permission_codes);
  end if;
  return jsonb_build_object('revision',coalesce(v_item.revision,0),'isOpen',v_subject.is_open,
    'assigneeMembershipId',v_assignee,'dueOn',v_item.due_on,'waitingReason',v_item.waiting_reason,
    'assignmentEnded',v_item.assignee_membership_id is not null and v_assignee is null,
    'candidates',v_candidates);
end;
$$;
revoke all on function public.get_operational_follow_up(uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_operational_follow_up(uuid,text,uuid) to authenticated;

create function public.record_operational_follow_up(
  p_organization_id uuid,p_kind text,p_resource_id uuid,p_expected_revision integer,p_operation_id uuid,
  p_assignee_membership_id uuid,p_due_on date,p_waiting_reason text
)
returns jsonb
language plpgsql security definer
set search_path=''
as $$
declare
  v_actor uuid := auth.uid();
  v_subject private.operational_follow_up_subjects%rowtype;
  v_old private.operational_follow_ups%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_hash text;
  v_result jsonb;
  v_revision integer;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_expected_revision is null or p_expected_revision<0 or p_operation_id is null
    or p_kind is null or p_kind not in ('work_order','conversation','inquiry','tour') or p_resource_id is null
    or (p_waiting_reason is not null and p_waiting_reason not in ('resident','owner','vendor','staff','provider','other'))
    or (p_due_on is not null and p_due_on not between date '1900-01-01' and date '2199-12-31') then
    raise exception using errcode='22023',message='INVALID_FOLLOW_UP';
  end if;

  if not exists (select 1 from private.operational_follow_up_subjects s
    where s.organization_id=p_organization_id and s.kind=p_kind and s.resource_id=p_resource_id
      and private.can_manage_operational_follow_up(s.property_id,s.permission_codes)) then
    raise exception using errcode='P0002',message='FOLLOW_UP_NOT_FOUND';
  end if;
  -- Serialize with canonical transitions. Prospect replies take this advisory lock before their row.
  if p_kind='work_order' then
    perform 1 from public.work_orders w where w.id=p_resource_id and w.organization_id=p_organization_id
      and private.has_property_access(w.property_id,'maintenance.manage') for update;
  elsif p_kind='conversation' then
    perform 1 from public.conversations c where c.id=p_resource_id and c.organization_id=p_organization_id
      and private.is_conversation_operator(c.id) for update;
  elsif p_kind='inquiry' then
    perform pg_advisory_xact_lock(hashtextextended('rental-prospect-chat:inquiry:'||p_resource_id::text,0));
    perform 1 from public.rental_inquiries i where i.id=p_resource_id and i.organization_id=p_organization_id for update;
  else
    perform pg_advisory_xact_lock(hashtextextended('rental-prospect-chat:tour:'||p_resource_id::text,0));
    perform 1 from public.rental_tour_requests t where t.id=p_resource_id and t.organization_id=p_organization_id for update;
  end if;
  if not found then raise exception using errcode='P0002',message='FOLLOW_UP_NOT_FOUND'; end if;
  select * into v_subject from private.operational_follow_up_subjects s
    where s.organization_id=p_organization_id and s.kind=p_kind and s.resource_id=p_resource_id
      and private.can_manage_operational_follow_up(s.property_id,s.permission_codes);
  if not found then raise exception using errcode='P0002',message='FOLLOW_UP_NOT_FOUND'; end if;

  v_hash := encode(sha256(convert_to(jsonb_build_array(p_kind,p_resource_id,p_expected_revision,
    p_assignee_membership_id,p_due_on,p_waiting_reason)::text,'UTF8')),'hex');
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
    values (p_organization_id,v_actor,'RecordOperationalFollowUp',p_operation_id::text,v_hash,now()+interval '24 hours')
    on conflict do nothing;
  if not found then
    select * into strict v_previous from private.idempotency_records r where r.organization_id=p_organization_id
      and r.actor_user_id=v_actor and r.route='RecordOperationalFollowUp' and r.idempotency_key=p_operation_id::text;
    if v_previous.request_hash<>v_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;
  if not v_subject.is_open then raise exception using errcode='55000',message='FOLLOW_UP_SUBJECT_CLOSED'; end if;
  if p_assignee_membership_id is not null then
    perform 1 from public.organization_memberships m
      where m.id=p_assignee_membership_id and m.organization_id=p_organization_id for share;
    if not found or not exists (
      select 1 from private.operational_follow_up_candidates(
        p_organization_id,v_subject.property_id,v_subject.permission_codes
      ) c where c.membership_id=p_assignee_membership_id
    ) then raise exception using errcode='42501',message='FOLLOW_UP_ASSIGNEE_UNAVAILABLE'; end if;
  end if;

  select * into v_old from private.operational_follow_ups f where f.organization_id=p_organization_id
    and (case p_kind when 'work_order' then f.work_order_id when 'conversation' then f.conversation_id
      when 'inquiry' then f.inquiry_id when 'tour' then f.tour_id end)=p_resource_id;
  if coalesce(v_old.revision,0)<>p_expected_revision then
    raise exception using errcode='40001',message='FOLLOW_UP_REVISION_CONFLICT';
  end if;
  v_revision := p_expected_revision+1;
  if v_old.id is null then
    insert into private.operational_follow_ups(organization_id,work_order_id,conversation_id,inquiry_id,tour_id,
      assignee_membership_id,due_on,waiting_reason,revision)
    values (p_organization_id,case when p_kind='work_order' then p_resource_id end,
      case when p_kind='conversation' then p_resource_id end,case when p_kind='inquiry' then p_resource_id end,
      case when p_kind='tour' then p_resource_id end,p_assignee_membership_id,p_due_on,p_waiting_reason,v_revision);
  else
    update private.operational_follow_ups set assignee_membership_id=p_assignee_membership_id,due_on=p_due_on,
      waiting_reason=p_waiting_reason,revision=v_revision,updated_at=now() where id=v_old.id;
  end if;

  v_result := jsonb_build_object('revision',v_revision,'assigneeMembershipId',p_assignee_membership_id,
    'dueOn',p_due_on,'waitingReason',p_waiting_reason);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,
    correlation_id,before_data,after_data)
  values (p_organization_id,v_actor,'user','operational_follow_up.recorded',p_kind,p_resource_id,p_operation_id,
    jsonb_build_object('revision',p_expected_revision,'assigneeMembershipId',v_old.assignee_membership_id,
      'dueOn',v_old.due_on,'waitingReason',v_old.waiting_reason),v_result);
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'operational_follow_up.recorded',p_kind,p_resource_id,p_operation_id,
    jsonb_build_object('revision',v_revision,'kind',p_kind,'resourceId',p_resource_id));
  update private.idempotency_records set state='completed',response_status=200,response_body=v_result,
    resource_type=p_kind,resource_id=p_resource_id,completed_at=now() where organization_id=p_organization_id
      and actor_user_id=v_actor and route='RecordOperationalFollowUp' and idempotency_key=p_operation_id::text;
  return v_result;
end;
$$;
revoke all on function public.record_operational_follow_up(uuid,text,uuid,integer,uuid,uuid,date,text) from public,anon,authenticated,service_role;
grant execute on function public.record_operational_follow_up(uuid,text,uuid,integer,uuid,uuid,date,text) to authenticated;

create function public.get_operational_attention_page(
  p_organization_id uuid,p_after_due_on date default null,p_after_kind text default null,
  p_after_resource_id uuid default null
)
returns jsonb
language plpgsql security definer
set search_path=''
as $$
declare
  v_result jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  if (p_after_resource_id is null and (p_after_kind is not null or p_after_due_on is not null))
    or (p_after_resource_id is not null and (p_after_kind is null or p_after_kind not in ('work_order','conversation','inquiry','tour'))) then
    raise exception using errcode='22023',message='INVALID_ATTENTION_CURSOR';
  end if;
  with scoped as materialized (
    select s.*,f.id as follow_up_id,f.due_on,f.waiting_reason,f.assignee_membership_id
    from private.operational_follow_up_subjects s
    left join private.operational_follow_ups f on f.organization_id=s.organization_id
      and (f.work_order_id=s.resource_id and s.kind='work_order'
        or f.conversation_id=s.resource_id and s.kind='conversation'
        or f.inquiry_id=s.resource_id and s.kind='inquiry' or f.tour_id=s.resource_id and s.kind='tour')
    where s.organization_id=p_organization_id and s.is_open
      and private.can_manage_operational_follow_up(s.property_id,s.permission_codes)
      and (s.kind in ('work_order','inquiry') or f.id is not null
        or (s.kind='tour' and (select m.author_key from private.rental_prospect_messages m
          where m.organization_id=s.organization_id and m.case_kind='tour' and m.case_id=s.resource_id
          order by m.created_at desc,m.id desc limit 1)='renter') or (select m.sender_type from public.messages m
        where m.organization_id=s.organization_id and m.conversation_id=s.resource_id
        order by m.sent_at desc,m.id desc limit 1) in ('resident','owner'))
  ), page as (
    select q.*,coalesce(q.due_on,'infinity'::date) as sort_date from scoped q
    where p_after_resource_id is null or (coalesce(q.due_on,'infinity'::date),q.kind,q.resource_id) >
      (coalesce(p_after_due_on,'infinity'::date),p_after_kind,p_after_resource_id)
    order by sort_date,q.kind,q.resource_id limit 31
  ), visible as (
    select p.*,names.label as assignee
    from page p
    left join lateral (
      select a.label from private.operational_follow_up_candidates(p_organization_id,p.property_id,p.permission_codes) a
      where a.membership_id=case when p.follow_up_id is null then
        private.default_operational_follow_up_assignee(p_organization_id,p.property_id,p.permission_codes)
        else p.assignee_membership_id end
    ) names on true
    order by p.sort_date,p.kind,p.resource_id limit 30
  )
  select jsonb_build_object(
    'count',(select count(*) from scoped),
    'hasMore',(select count(*)>30 from page),
    'items',coalesce(jsonb_agg(jsonb_build_object('kind',v.kind,'resourceId',v.resource_id,'requestId',v.request_id,
      'label',v.label,'unitId',v.unit_id,'propertyName',pr.name,'assigneeLabel',v.assignee,'dueOn',v.due_on,
      'waitingReason',v.waiting_reason,'overdue',coalesce(v.due_on < (now() at time zone coalesce(tz.name,'UTC'))::date,false)
    ) order by v.sort_date,v.kind,v.resource_id),'[]'::jsonb))
  into v_result from visible v join public.properties pr on pr.id=v.property_id and pr.organization_id=v.organization_id
    left join pg_catalog.pg_timezone_names tz on tz.name=pr.time_zone;
  return v_result;
end;
$$;
revoke all on function public.get_operational_attention_page(uuid,date,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_operational_attention_page(uuid,date,text,uuid) to authenticated;

-- Explicit workspace readers also constrain relationship access for users who have both roles.
create or replace function public.get_conversation_workspace(p_organization_id uuid)
returns jsonb
language plpgsql security definer
set search_path=''
as $$
begin
  perform private.enter_organization_context(p_organization_id);
  return (select jsonb_build_object('items',coalesce(jsonb_agg(item.data order by item.ordinality),'[]'::jsonb))
    from jsonb_array_elements(public.get_conversation_workspace()->'items') with ordinality as item(data,ordinality)
    join public.conversations c on c.id=(item.data->>'conversationId')::uuid
      and c.organization_id=p_organization_id);
end;
$$;

-- The operator detail is an exact-workspace command. Resident and owner detail still use their relationship path.
create or replace function public.get_conversation_detail(p_organization_id uuid,p_conversation_id uuid)
returns jsonb
language plpgsql security definer
set search_path=''
as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if not exists (select 1 from public.conversations c where c.id=p_conversation_id
    and c.organization_id=p_organization_id and private.can_access_conversation(c.id)) then
    raise exception using errcode='P0002',message='CONVERSATION_NOT_FOUND';
  end if;
  return public.get_conversation_detail(p_conversation_id);
end;
$$;

commit;
