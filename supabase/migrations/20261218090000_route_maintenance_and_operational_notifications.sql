begin;

-- Maintenance requests now have a named owner, and the operational events that already reach the
-- outbox now reach a person. Before this migration the outbox was an event log only: a
-- `notification.requested` row for a new maintenance request, a finalized owner statement or a
-- recorded remittance sent nothing, and rent, receipts and failed payments had no mail at all.
-- See docs/implementation/PIPELINE_MAP.md.

-- 1. Who is responsible for a maintenance request ------------------------------------------------

alter table public.maintenance_requests
  add column if not exists assigned_membership_id uuid,
  add column if not exists assigned_at timestamptz;
alter table public.maintenance_requests
  add constraint maintenance_requests_assignee_fk foreign key (organization_id,assigned_membership_id)
  references public.organization_memberships(organization_id,id) on delete restrict;
create index if not exists maintenance_requests_assignee_idx
  on public.maintenance_requests(assigned_membership_id,status) where assigned_membership_id is not null;

-- Staff who may take a request at this property: the same rule as private.has_property_access with
-- maintenance.manage. A coordinator scoped to the property ranks first, so inviting one and scoping
-- them to a building is how a manager gives that building a dedicated maintenance contact.
create or replace function private.maintenance_assignee_candidates(p_org uuid,p_property uuid)
returns table(membership_id uuid,user_id uuid,role_code text,display_name text,locale text,rank integer,starts_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select m.id,m.user_id,m.role_code,
    coalesce(nullif(btrim(p.display_name),''),'Team member'),
    case when p.locale in ('en-US','en-CA','es-MX','fr-CA') then p.locale else 'en-US' end,
    case
      when sc.membership_id is not null and m.role_code='maintenance_coordinator' then 1
      when m.role_code='maintenance_coordinator' then 2
      when sc.membership_id is not null and m.role_code='property_manager' then 3
      when m.role_code='property_manager' then 4
      when m.role_code='org_admin' then 5
      when m.role_code='org_owner' then 6
      else 7
    end,
    m.starts_at
  from public.organization_memberships m
  join public.organizations o on o.id=m.organization_id and o.status in ('trial','active','closing')
  join public.role_definitions rd on rd.code=m.role_code
  join public.profiles p on p.user_id=m.user_id and p.status='active'
  left join public.membership_property_scopes sc on sc.organization_id=m.organization_id
    and sc.membership_id=m.id and sc.property_id=p_property
  where m.organization_id=p_org and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
    and exists(select 1 from public.role_permissions rp where rp.role_code=m.role_code
      and rp.permission_code in ('*','maintenance.manage'))
    and (sc.membership_id is not null or (rd.organization_wide_allowed and not exists(
      select 1 from public.membership_property_scopes s where s.membership_id=m.id)))
$$;
revoke all on function private.maintenance_assignee_candidates(uuid,uuid) from public,anon,authenticated;

create or replace function private.default_maintenance_assignee(p_org uuid,p_property uuid)
returns uuid language sql stable security definer set search_path = ''
as $$
  select c.membership_id from private.maintenance_assignee_candidates(p_org,p_property) c
  order by c.rank,c.starts_at,c.membership_id limit 1
$$;
revoke all on function private.default_maintenance_assignee(uuid,uuid) from public,anon,authenticated;

create or replace function private.default_maintenance_request_assignee()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.assigned_membership_id is null then
    new.assigned_membership_id := private.default_maintenance_assignee(new.organization_id,new.property_id);
    if new.assigned_membership_id is not null then new.assigned_at := coalesce(new.assigned_at,now()); end if;
  end if;
  return new;
end;
$$;
create trigger default_maintenance_request_assignee before insert on public.maintenance_requests
  for each row execute function private.default_maintenance_request_assignee();

-- Open requests that predate assignment get the same default a new request would get.
update public.maintenance_requests mr
set assigned_membership_id=private.default_maintenance_assignee(mr.organization_id,mr.property_id),assigned_at=now()
where mr.assigned_membership_id is null and mr.status not in ('completed','closed','canceled');

create or replace function public.assign_maintenance_request(
  p_organization_id uuid,
  p_maintenance_request_id uuid,
  p_assignee_membership_id uuid,
  p_expected_version integer,
  p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_request public.maintenance_requests%rowtype;
  v_previous private.idempotency_records%rowtype;
  v_request_hash text;
  v_correlation_id uuid := gen_random_uuid();
  v_changed boolean;
  v_version integer;
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_organization_id is null or p_maintenance_request_id is null or p_assignee_membership_id is null then
    raise exception using errcode='22023',message='MAINTENANCE_ASSIGNMENT_INVALID';
  end if;
  if p_expected_version is null or p_expected_version<1 then
    raise exception using errcode='23514',message='INVALID_EXPECTED_VERSION';
  end if;

  select * into v_request from public.maintenance_requests mr
  where mr.organization_id=p_organization_id and mr.id=p_maintenance_request_id
  for update;
  if not found then raise exception using errcode='P0002',message='MAINTENANCE_REQUEST_NOT_FOUND'; end if;
  if not private.has_property_access(v_request.property_id,'maintenance.manage') then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'maintenanceRequestId',p_maintenance_request_id,
    'assigneeMembershipId',p_assignee_membership_id,'expectedVersion',p_expected_version
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='AssignMaintenanceRequest' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  -- Guards that depend on current state run after the replay short-circuit.
  if v_request.version<>p_expected_version then
    raise exception using errcode='40001',message='VERSION_CONFLICT';
  end if;
  if v_request.status in ('completed','closed','canceled') then
    raise exception using errcode='23514',message='MAINTENANCE_REQUEST_NOT_ASSIGNABLE';
  end if;
  if not exists(select 1 from private.maintenance_assignee_candidates(p_organization_id,v_request.property_id) c
    where c.membership_id=p_assignee_membership_id) then
    raise exception using errcode='23514',message='MAINTENANCE_ASSIGNEE_NOT_ELIGIBLE';
  end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'AssignMaintenanceRequest',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  v_changed := v_request.assigned_membership_id is distinct from p_assignee_membership_id;
  v_version := v_request.version;
  if v_changed then
    update public.maintenance_requests mr
    set assigned_membership_id=p_assignee_membership_id,assigned_at=now(),version=mr.version+1
    where mr.organization_id=p_organization_id and mr.id=p_maintenance_request_id
    returning mr.version into v_version;

    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (p_organization_id,v_actor_id,'user','maintenance_request.assigned','maintenance_request',p_maintenance_request_id,v_correlation_id,
      jsonb_build_object('assigneeMembershipId',v_request.assigned_membership_id,'version',v_request.version),
      jsonb_build_object('assigneeMembershipId',p_assignee_membership_id,'version',v_version));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'maintenance_request.assigned','maintenance_request',p_maintenance_request_id,v_correlation_id,
      jsonb_build_object('requestId',p_maintenance_request_id,'propertyId',v_request.property_id,
        'assigneeMembershipId',p_assignee_membership_id,'previousAssigneeMembershipId',v_request.assigned_membership_id));
  end if;

  v_response := jsonb_build_object('maintenanceRequestId',p_maintenance_request_id,
    'assigneeMembershipId',p_assignee_membership_id,'version',v_version,'changed',v_changed);
  update private.idempotency_records r set state='completed',response_status=200,response_body=v_response,
    resource_type='maintenance_request',resource_id=p_maintenance_request_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='AssignMaintenanceRequest' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;
revoke all on function public.assign_maintenance_request(uuid,uuid,uuid,integer,text) from public,anon;
grant execute on function public.assign_maintenance_request(uuid,uuid,uuid,integer,text) to authenticated;

create or replace function public.list_maintenance_assignees(p_organization_id uuid,p_maintenance_request_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_request public.maintenance_requests%rowtype;
begin
  perform private.enter_organization_context(p_organization_id);
  select * into v_request from public.maintenance_requests mr
  where mr.organization_id=p_organization_id and mr.id=p_maintenance_request_id;
  if not found or not (private.has_property_access(v_request.property_id,'maintenance.read')
    or private.has_property_access(v_request.property_id,'maintenance.manage')) then
    raise exception using errcode='P0002',message='MAINTENANCE_REQUEST_NOT_FOUND';
  end if;
  return jsonb_build_object(
    'maintenanceRequestId',v_request.id,
    'version',v_request.version,
    'assigneeMembershipId',v_request.assigned_membership_id,
    'canAssign',private.has_property_access(v_request.property_id,'maintenance.manage')
      and v_request.status not in ('completed','closed','canceled'),
    'items',coalesce((
      select jsonb_agg(jsonb_build_object('membershipId',c.membership_id,'displayName',c.display_name,
        'roleCode',c.role_code,'isMe',c.user_id=(select auth.uid())) order by c.rank,c.display_name,c.membership_id)
      from private.maintenance_assignee_candidates(p_organization_id,v_request.property_id) c
    ),'[]'::jsonb)
  );
end;
$$;
revoke all on function public.list_maintenance_assignees(uuid,uuid) from public,anon;
grant execute on function public.list_maintenance_assignees(uuid,uuid) to authenticated;

-- Every operator maintenance read (list and detail) is built by this one function, so the assignee
-- appears everywhere at once. Body copied from 20261204022810 with the assignee block appended.
create or replace function private.operator_maintenance_item(p_request_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
      'maintenanceRequestId',id,'organizationId',organization_id,'publicReference',public_reference,'propertyName',property_name,'unitCode',unit_code,
      'propertyTimeZone',property_time_zone,'category',category,'title',title,'description',description,'priorityRequested',priority_requested,
      'officialPriority',priority,'status',status,'accessPermission',access_permission,'preferredTimes',preferred_times,
      'createdAt',created_at,'targetAt',target_at,'evidenceCount',(select count(*) from private.maintenance_request_evidence e where e.maintenance_request_id=visible.id),
      'workOrder',(
        select jsonb_build_object(
          'workOrderId',w.id,'publicReference',w.public_reference,'status',w.status,'scope',w.scope,
          'vendorId',w.vendor_id,'vendorName',ve.display_name,
          'scheduledStart',w.scheduled_start,'scheduledEnd',w.scheduled_end,'startedAt',w.started_at,
          'completedAt',w.completed_at,'completionSummary',w.completion_summary,
          'estimatedCostMinor',w.estimated_cost_minor,'actualCostMinor',w.actual_cost_minor,'currencyCode',w.currency_code,
          'ownerApprovalRequired',w.owner_approval_required,'ownerApprovalStatus',w.owner_approval_status,
          'canceledReason',w.canceled_reason,'version',w.version,
          'evidenceCount',(select count(*) from private.work_order_evidence e where e.work_order_id=w.id),
          'cost',(
            select jsonb_build_object(
              'journalTransactionId',jt.id,
              'amountMinor',(select coalesce(sum(je.debit_minor),0) from public.journal_entries je where je.journal_transaction_id=jt.id),
              'currencyCode',jt.currency_code
            )
            from public.journal_transactions jt
            where jt.organization_id=w.organization_id and jt.source_type='work_order'
              and jt.source_id=w.id and jt.transaction_type='maintenance_cost'
            limit 1
          )
        )
        from public.work_orders w left join public.vendors ve on ve.id=w.vendor_id
        where w.maintenance_request_id=visible.id and w.status<>'canceled'
        order by w.created_at desc,w.id desc limit 1
      ),
      'version',visible.version,'assignedAt',visible.assigned_at,
      'assignee',(
        select jsonb_build_object('membershipId',m.id,'displayName',coalesce(nullif(btrim(pr.display_name),''),'Team member'),
          'roleCode',m.role_code,'isMe',m.user_id=(select auth.uid()),
          'active',m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now()))
        from public.organization_memberships m left join public.profiles pr on pr.user_id=m.user_id
        where m.organization_id=visible.organization_id and m.id=visible.assigned_membership_id
      )
    )
  from (
    select mr.*,p.name as property_name,p.time_zone as property_time_zone,u.unit_code
    from public.maintenance_requests mr
    join public.properties p on p.organization_id=mr.organization_id and p.id=mr.property_id
    join public.units u on u.organization_id=mr.organization_id and u.property_id=mr.property_id and u.id=mr.unit_id
    where mr.id=p_request_id
  ) visible
$$;

-- 2. Who hears about what ------------------------------------------------------------------------

-- Category mail is what a recipient may silence. Owner approvals ride with maintenance, statements
-- and remittances with documents. owner_invitation stays uncategorized access mail.
create or replace function private.notification_template_category(p_template_code text)
returns text language sql immutable set search_path = ''
as $$
  select case
    when p_template_code like 'payment%' or p_template_code like 'receipt%' then 'payments'
    when p_template_code like 'maintenance%' or p_template_code like 'work_order%'
      or p_template_code like 'owner_approval%' then 'maintenance'
    when p_template_code like 'conversation%' or p_template_code like 'message%' then 'messages'
    when p_template_code like 'document%' or p_template_code like 'statement%'
      or p_template_code like 'owner_statement%' or p_template_code like 'owner_remittance%' then 'documents'
    when p_template_code like 'announcement%' then 'announcements'
    else null
  end
$$;

create or replace function private.notification_locale(p_locale text)
returns text language sql immutable set search_path = ''
as $$ select case when p_locale in ('en-US','en-CA','es-MX','fr-CA') then p_locale else 'en-US' end $$;

-- Residents who currently live in the tenancy and have portal access.
create or replace function private.tenancy_resident_recipients(p_org uuid,p_tenancy uuid)
returns table(user_id uuid,locale text)
language sql stable security definer set search_path = ''
as $$
  select distinct on (ur.user_id) ur.user_id,private.notification_locale(p.locale)
  from public.tenancies t
  join public.household_members hm on hm.organization_id=t.organization_id and hm.household_id=t.household_id
    and hm.starts_on<=current_date and (hm.ends_on is null or hm.ends_on>=current_date)
  join public.user_relationships ur on ur.organization_id=t.organization_id
    and ur.relationship_type='resident_person' and ur.relationship_id=hm.person_id and ur.status='active'
  join public.profiles p on p.user_id=ur.user_id and p.status='active'
  where t.organization_id=p_org and t.id=p_tenancy
  order by ur.user_id
$$;
revoke all on function private.tenancy_resident_recipients(uuid,uuid) from public,anon,authenticated;

create or replace function private.owner_entity_recipients(p_org uuid,p_owner_entity uuid)
returns table(user_id uuid,locale text)
language sql stable security definer set search_path = ''
as $$
  select distinct on (ur.user_id) ur.user_id,private.notification_locale(p.locale)
  from public.user_relationships ur
  join public.owner_entities oe on oe.organization_id=ur.organization_id and oe.id=ur.relationship_id and oe.status='active'
  join public.profiles p on p.user_id=ur.user_id and p.status='active'
  where ur.organization_id=p_org and ur.relationship_type='owner_entity'
    and ur.relationship_id=p_owner_entity and ur.status='active'
  order by ur.user_id
$$;
revoke all on function private.owner_entity_recipients(uuid,uuid) from public,anon,authenticated;

create or replace function private.queue_operational_email(
  p_org uuid,p_template text,p_user uuid,p_locale text,p_payload jsonb,p_key text)
returns void language sql security definer set search_path = ''
as $$
  insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
  values (p_org,p_template,private.notification_locale(p_locale),'email',p_user,p_payload,p_key)
  on conflict (channel,idempotency_key) do nothing
$$;
revoke all on function private.queue_operational_email(uuid,text,uuid,text,jsonb,text) from public,anon,authenticated;

-- The outbox consumer for operational events. It runs inside the command that wrote the event, so a
-- defect here must never undo that command: rent posting and payment settlement matter more than the
-- email about them. Any error is reported as a warning and the event is kept.
create or replace function private.queue_operational_notifications()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_request record;
  v_payment record;
  v_charge record;
  v_approval record;
  v_recipient record;
  v_request_id uuid;
  v_stage text;
  v_property_name text;
begin
  case
  when new.event_type in ('maintenance_request.submitted','maintenance_request.assigned') then
    select mr.id,mr.public_reference,mr.title,mr.category,mr.priority_requested,p.name as property_name,u.unit_code,
      m.user_id as assignee_user_id,pr.locale as assignee_locale
    into v_request
    from public.maintenance_requests mr
    join public.properties p on p.organization_id=mr.organization_id and p.id=mr.property_id
    join public.units u on u.organization_id=mr.organization_id and u.id=mr.unit_id
    join public.organization_memberships m on m.organization_id=mr.organization_id and m.id=mr.assigned_membership_id
      and m.status='active' and (m.ends_at is null or m.ends_at>now())
    join public.profiles pr on pr.user_id=m.user_id and pr.status='active'
    where mr.organization_id=new.organization_id and mr.id=new.aggregate_id;
    if found and v_request.assignee_user_id is distinct from v_actor then
      perform private.queue_operational_email(new.organization_id,
        case new.event_type when 'maintenance_request.submitted' then 'maintenance_request_submitted_operator'
          else 'maintenance_request_assigned' end,
        v_request.assignee_user_id,v_request.assignee_locale,
        jsonb_build_object('requestId',v_request.id,'publicReference',v_request.public_reference,'title',v_request.title,
          'category',v_request.category,'propertyName',v_request.property_name,'unitCode',v_request.unit_code,
          'priorityRequested',v_request.priority_requested),
        'ops:'||new.id::text||':'||v_request.assignee_user_id::text);
    end if;

  when new.event_type in ('work_order.created','work_order.completed','maintenance_request.closed_without_work_order') then
    if new.event_type='maintenance_request.closed_without_work_order' then
      v_request_id := new.aggregate_id;
      v_stage := 'closed';
    else
      select w.maintenance_request_id into v_request_id from public.work_orders w
      where w.organization_id=new.organization_id
        and w.id=coalesce(nullif(new.payload->>'workOrderId','')::uuid,new.aggregate_id);
      v_stage := case new.event_type when 'work_order.created' then 'arranged' else 'completed' end;
    end if;
    select mr.id,mr.public_reference,mr.reported_by_user_id,pr.locale into v_request
    from public.maintenance_requests mr
    join public.profiles pr on pr.user_id=mr.reported_by_user_id and pr.status='active'
    where mr.organization_id=new.organization_id and mr.id=v_request_id;
    if found and v_request.reported_by_user_id is distinct from v_actor then
      perform private.queue_operational_email(new.organization_id,'maintenance_request_update',
        v_request.reported_by_user_id,v_request.locale,
        jsonb_build_object('requestId',v_request.id,'publicReference',v_request.public_reference,'stage',v_stage),
        'ops:'||new.id::text||':'||v_request.reported_by_user_id::text);
    end if;

  when new.event_type in ('receipt.generated','payment.failed') then
    select pay.id,pay.public_reference,pay.amount_minor,pay.currency_code,pay.tenancy_id into v_payment
    from public.payments pay
    where pay.organization_id=new.organization_id
      and pay.id=coalesce(nullif(new.payload->>'paymentId','')::uuid,new.aggregate_id);
    if found and v_payment.tenancy_id is not null
      and (new.event_type='payment.failed' or nullif(new.payload->>'documentId','') is not null) then
      for v_recipient in select * from private.tenancy_resident_recipients(new.organization_id,v_payment.tenancy_id) loop
        perform private.queue_operational_email(new.organization_id,
          case new.event_type when 'receipt.generated' then 'payment_receipt' else 'payment_failed' end,
          v_recipient.user_id,v_recipient.locale,
          jsonb_build_object('paymentReference',v_payment.public_reference,'amountMinor',v_payment.amount_minor,
            'currencyCode',v_payment.currency_code,'documentId',nullif(new.payload->>'documentId','')),
          'ops:'||new.id::text||':'||v_recipient.user_id::text);
      end loop;
    end if;

  when new.event_type='charge.posted' then
    -- Rent only, and never for a backdated charge: an import of last month's rent is not news.
    select c.id,c.tenancy_id,c.amount_minor,c.currency_code,c.due_date into v_charge
    from public.charges c
    where c.organization_id=new.organization_id and c.id=new.aggregate_id and c.charge_type='rent'
      and c.due_date>=current_date-3;
    if found then
      for v_recipient in select * from private.tenancy_resident_recipients(new.organization_id,v_charge.tenancy_id) loop
        perform private.queue_operational_email(new.organization_id,'payment_due',v_recipient.user_id,v_recipient.locale,
          jsonb_build_object('amountMinor',v_charge.amount_minor,'currencyCode',v_charge.currency_code,'dueDate',v_charge.due_date),
          'ops:'||new.id::text||':'||v_recipient.user_id::text);
      end loop;
    end if;

  when new.event_type='owner_approval.requested' then
    for v_approval in
      select a.id,a.owner_entity_id,a.amount_minor,a.currency_code,a.approval_type,p.name as property_name
      from public.owner_approval_requests a
      join public.properties p on p.organization_id=a.organization_id and p.id=a.property_id
      where a.organization_id=new.organization_id and a.work_order_id=new.aggregate_id
        and a.approval_round=nullif(new.payload->>'round','')::integer and a.status='pending'
    loop
      for v_recipient in select * from private.owner_entity_recipients(new.organization_id,v_approval.owner_entity_id) loop
        perform private.queue_operational_email(new.organization_id,'owner_approval_requested',v_recipient.user_id,v_recipient.locale,
          jsonb_build_object('approvalId',v_approval.id,'amountMinor',v_approval.amount_minor,'currencyCode',v_approval.currency_code,
            'approvalType',v_approval.approval_type,'propertyName',v_approval.property_name),
          'ops:'||new.id::text||':'||v_approval.id::text||':'||v_recipient.user_id::text);
      end loop;
    end loop;

  when new.event_type in ('owner_statement.finalized','owner_remittance.recorded') then
    select p.name into v_property_name from public.properties p
    where p.organization_id=new.organization_id and p.id=nullif(new.payload->>'propertyId','')::uuid;
    for v_recipient in select * from private.owner_entity_recipients(new.organization_id,nullif(new.payload->>'ownerId','')::uuid) loop
      perform private.queue_operational_email(new.organization_id,
        case new.event_type when 'owner_statement.finalized' then 'owner_statement_ready' else 'owner_remittance_recorded' end,
        v_recipient.user_id,v_recipient.locale,
        jsonb_build_object('snapshotId',nullif(new.payload->>'snapshotId',''),'propertyName',v_property_name,
          'periodStart',new.payload#>>'{period,start}','periodEnd',new.payload#>>'{period,end}',
          'amountMinor',nullif(new.payload->>'amountMinor','')::bigint,'currencyCode',nullif(new.payload->>'currency','')),
        'ops:'||new.id::text||':'||v_recipient.user_id::text);
    end loop;

  else
    null;
  end case;
  return new;
exception when others then
  raise warning 'OPERATIONAL_NOTIFICATION_SKIPPED event=% type=% sqlstate=%',new.id,new.event_type,sqlstate;
  return new;
end;
$$;
revoke all on function private.queue_operational_notifications() from public,anon,authenticated;

create trigger queue_operational_notifications after insert on private.outbox_events
  for each row when (new.event_type in (
    'maintenance_request.submitted','maintenance_request.assigned',
    'work_order.created','work_order.completed','maintenance_request.closed_without_work_order',
    'receipt.generated','payment.failed','charge.posted',
    'owner_approval.requested','owner_statement.finalized','owner_remittance.recorded'
  ))
  execute function private.queue_operational_notifications();

-- 3. Rent still unpaid three days after it was due ---------------------------------------------------

-- Called by the notification cron. One reminder per charge per resident, between 3 and 10 days late
-- in the property's own time zone, while the charge is still open.
create or replace function public.queue_overdue_rent_reminders(p_limit integer default 200)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  v_charge record;
  v_recipient record;
  v_inserted integer;
  v_count integer := 0;
begin
  if p_limit is null or p_limit<1 or p_limit>1000 then
    raise exception using errcode='22023',message='LIMIT_INVALID';
  end if;
  for v_charge in
    select c.id,c.organization_id,c.tenancy_id,c.currency_code,c.due_date,
      c.amount_minor-coalesce((select sum(pa.amount_minor) from public.payment_allocations pa
        where pa.organization_id=c.organization_id and pa.charge_id=c.id and pa.reversed_at is null),0) as outstanding_minor
    from public.charges c
    join public.tenancies t on t.organization_id=c.organization_id and t.id=c.tenancy_id
    join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    join public.organizations o on o.id=c.organization_id and o.status in ('trial','active')
    where c.charge_type='rent' and c.status in ('open','partially_paid')
      and c.due_date between (now() at time zone p.time_zone)::date-10 and (now() at time zone p.time_zone)::date-3
      and not exists(select 1 from private.notification_jobs j
        where j.organization_id=c.organization_id and j.template_code='payment_overdue'
          and j.payload->>'chargeId'=c.id::text)
    order by c.due_date,c.id
    limit p_limit
  loop
    continue when v_charge.outstanding_minor<=0;
    for v_recipient in select * from private.tenancy_resident_recipients(v_charge.organization_id,v_charge.tenancy_id) loop
      insert into private.notification_jobs(organization_id,template_code,locale,channel,recipient_user_id,payload,idempotency_key)
      values (v_charge.organization_id,'payment_overdue',v_recipient.locale,'email',v_recipient.user_id,
        jsonb_build_object('chargeId',v_charge.id,'amountMinor',v_charge.outstanding_minor,
          'currencyCode',v_charge.currency_code,'dueDate',v_charge.due_date),
        'rent-overdue:'||v_charge.id::text||':'||v_recipient.user_id::text)
      on conflict (channel,idempotency_key) do nothing;
      get diagnostics v_inserted = row_count;
      v_count := v_count+v_inserted;
    end loop;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.queue_overdue_rent_reminders(integer) from public,anon,authenticated;
grant execute on function public.queue_overdue_rent_reminders(integer) to service_role;

commit;
