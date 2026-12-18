begin;

-- Maintenance technicians: a role for the person who does the repair, not the person who dispatches
-- it. Before this migration the only maintenance role was the coordinator, whose maintenance.manage
-- lets them pick vendors, enter costs, cancel jobs and reassign work, so a field technician had to be
-- given all of that or nothing. See docs/implementation/PIPELINE_MAP.md.
--
-- A technician can read maintenance at the properties they are scoped to (maintenance.read) and, on a
-- request assigned to them, open an in-house work order, book the visit, start it, complete it with
-- a summary and photos, and leave the resident a note (maintenance.work). They cannot choose a
-- vendor, set an estimate or cost, ask for owner approval, change the priority, cancel, close,
-- reassign, or act on a job that is assigned to someone else. Every one of those is refused in the
-- command, not hidden in the page.

-- 1. The role ----------------------------------------------------------------------------------

insert into public.role_definitions(code,display_name,organization_wide_allowed)
values ('maintenance_technician','Maintenance technician',false)
on conflict do nothing;

insert into public.role_permissions(role_code,permission_code) values
  ('maintenance_technician','maintenance.read'),
  ('maintenance_technician','maintenance.work')
on conflict do nothing;

-- 2. Who may work a request --------------------------------------------------------------------

-- private.has_property_access for a named user instead of the session. Commands that run as
-- service_role on a user's behalf (finalize_document) have no auth.uid() to ask.
create function private.user_has_property_permission(p_user uuid,p_property uuid,p_permission text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select p_user is not null and exists(
    select 1
    from public.properties p
    join public.organization_memberships m on m.organization_id=p.organization_id
    join public.role_permissions rp on rp.role_code=m.role_code
    join public.role_definitions rd on rd.code=m.role_code
    where p.id=p_property and m.user_id=p_user and m.status='active'
      and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
      and (rp.permission_code='*' or rp.permission_code=p_permission)
      and (
        exists(select 1 from public.membership_property_scopes s where s.membership_id=m.id and s.property_id=p.id)
        or (rd.organization_wide_allowed and not exists(
          select 1 from public.membership_property_scopes s2 where s2.membership_id=m.id))
      )
  )
$$;
revoke all on function private.user_has_property_permission(uuid,uuid,text) from public,anon,authenticated,service_role;

-- The request is assigned to this user's membership AND that membership still carries
-- maintenance.work at the request's property. Reassigning the request, ending the membership or
-- removing the property scope each end the technician's access at once.
create function private.user_works_maintenance_request(p_user uuid,p_request uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select p_user is not null and exists(
    select 1
    from public.maintenance_requests mr
    join public.organization_memberships m on m.organization_id=mr.organization_id and m.id=mr.assigned_membership_id
    where mr.id=p_request and m.user_id=p_user
      and private.user_has_property_permission(p_user,mr.property_id,'maintenance.work')
  )
$$;
revoke all on function private.user_works_maintenance_request(uuid,uuid) from public,anon,authenticated,service_role;

-- The session form, used by commands. has_property_access keeps the active-organization fence.
create function private.can_work_maintenance_request(p_request uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists(
    select 1
    from public.maintenance_requests mr
    join public.organization_memberships m on m.organization_id=mr.organization_id and m.id=mr.assigned_membership_id
    where mr.id=p_request and m.user_id=(select auth.uid())
      and private.has_property_access(mr.property_id,'maintenance.work')
  )
$$;
revoke all on function private.can_work_maintenance_request(uuid) from public,anon,authenticated,service_role;

-- 3. Technicians can be given a request, but never by default ------------------------------------

-- Same body as 20261218090000 with maintenance.work accepted. A technician ranks last, and the
-- default below skips them: a new request still lands with someone who can dispatch it.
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
      when m.role_code='maintenance_technician' then 8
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
      and rp.permission_code in ('*','maintenance.manage','maintenance.work'))
    and (sc.membership_id is not null or (rd.organization_wide_allowed and not exists(
      select 1 from public.membership_property_scopes s where s.membership_id=m.id)))
$$;

create or replace function private.default_maintenance_assignee(p_org uuid,p_property uuid)
returns uuid language sql stable security definer set search_path = ''
as $$
  select c.membership_id from private.maintenance_assignee_candidates(p_org,p_property) c
  where c.role_code<>'maintenance_technician'
  order by c.rank,c.starts_at,c.membership_id limit 1
$$;

-- 4. Reads: what the signed-in person may do, and a "mine" queue --------------------------------

-- Body copied from 20261218150000 with canManage and canWork added, so the page offers only the
-- actions the command will accept.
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
          'residentNote',w.resident_note,'residentNoteUpdatedAt',w.resident_note_updated_at,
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
      'canManage',private.has_property_access(visible.property_id,'maintenance.manage'),
      'canWork',private.can_work_maintenance_request(visible.id),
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


-- Body copied from 20261204010100 with the 'mine' view: open requests assigned to the caller.
create or replace function public.get_operator_maintenance_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_created_at timestamptz;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('open','untriaged','assigned','overdue','history','mine')
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_MAINTENANCE_PAGE';
  end if;
  if p_after_id is not null then
    select mr.created_at into v_created_at
    from public.maintenance_requests mr
    where mr.id=p_after_id and mr.organization_id=p_organization_id
      and (private.has_property_access(mr.property_id,'maintenance.read')
        or private.has_property_access(mr.property_id,'maintenance.manage'));
    if not found then
      raise exception using errcode='22023',message='INVALID_MAINTENANCE_CURSOR';
    end if;
  end if;

  return (
    with scoped as (
      select mr.id,mr.created_at,mr.status,mr.target_at,
        mr.assigned_membership_id is not null and mr.assigned_membership_id in (
          select m.id from public.organization_memberships m
          where m.organization_id=p_organization_id and m.user_id=(select auth.uid()) and m.status='active'
        ) as mine,
        exists(
          select 1 from public.work_orders w
          where w.organization_id=mr.organization_id and w.maintenance_request_id=mr.id
            and w.status not in ('closed','canceled','completed')
        ) as assigned
      from public.maintenance_requests mr
      where mr.organization_id=p_organization_id
        and (private.has_property_access(mr.property_id,'maintenance.read')
          or private.has_property_access(mr.property_id,'maintenance.manage'))
    ), queue as (
      select id,created_at,
        status not in ('closed','canceled') as is_open,
        status='new' as untriaged,
        status not in ('closed','canceled','completed') and assigned as assigned,
        coalesce(target_at<statement_timestamp(),false)
          and status not in ('closed','canceled','completed') as overdue,
        status in ('closed','canceled') as history,
        status not in ('closed','canceled','completed') and mine as mine
      from scoped
    ), matching as (
      select id,created_at from queue
      where case p_view when 'open' then is_open when 'untriaged' then untriaged
        when 'assigned' then assigned when 'overdue' then overdue when 'mine' then mine else history end
        and (p_after_id is null or (created_at,id)<(v_created_at,p_after_id))
      order by created_at desc,id desc
      limit p_limit+1
    ), page as (
      select id,created_at from matching order by created_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object(
        'open',count(*) filter (where is_open),
        'untriaged',count(*) filter (where untriaged),
        'assigned',count(*) filter (where assigned),
        'overdue',count(*) filter (where overdue),
        'history',count(*) filter (where history),
        'mine',count(*) filter (where mine)
      ) from queue),
      'items',coalesce((select jsonb_agg(private.operator_maintenance_item(id) order by created_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select id from page order by created_at,id limit 1) end
    )
  );
end;
$$;


-- 5. Commands: the technician path ---------------------------------------------------------------

-- Body copied from 20260723090000; only the authorization block changed.
create or replace function public.create_and_assign_work_order(
  p_organization_id uuid,
  p_maintenance_request_id uuid,
  p_vendor_id uuid,
  p_scope text,
  p_scheduled_start timestamptz,
  p_scheduled_end timestamptz,
  p_estimated_cost_minor bigint,
  p_currency_code text,
  p_owner_approval_required boolean,
  p_official_priority text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_request public.maintenance_requests%rowtype;
  v_book public.accounting_books%rowtype;
  v_threshold bigint;
  v_owner_approval_required boolean;
  v_owner_approval_status text;
  v_status public.work_order_status;
  v_work_order_id uuid := gen_random_uuid();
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
  if length(trim(coalesce(p_scope,''))) not between 3 and 2000 then
    raise exception using errcode='23514',message='INVALID_WORK_ORDER_SCOPE';
  end if;
  if p_scheduled_start is not null and p_scheduled_end is not null and p_scheduled_end<=p_scheduled_start then
    raise exception using errcode='23514',message='INVALID_SCHEDULE_WINDOW';
  end if;
  if p_estimated_cost_minor is not null and (p_estimated_cost_minor<0 or p_currency_code is null) then
    raise exception using errcode='23514',message='INVALID_ESTIMATED_COST';
  end if;
  if p_currency_code is not null and p_currency_code not in ('USD','CAD','MXN') then
    raise exception using errcode='23514',message='INVALID_CURRENCY';
  end if;
  if p_official_priority is not null and p_official_priority not in ('low','medium','high','emergency') then
    raise exception using errcode='23514',message='INVALID_PRIORITY';
  end if;

  select * into v_request from public.maintenance_requests r
  where r.id=p_maintenance_request_id and r.organization_id=p_organization_id
  for update;
  if not found then raise exception using errcode='P0002',message='MAINTENANCE_REQUEST_NOT_FOUND'; end if;
  if not private.has_property_access(v_request.property_id,'maintenance.manage') then
    -- A technician may open an in-house work order on a request assigned to them. Choosing a vendor,
    -- an estimate, an owner approval or the official priority stays with whoever dispatches the work.
    if not private.can_work_maintenance_request(v_request.id) then
      raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
    end if;
    if p_vendor_id is not null or p_estimated_cost_minor is not null or p_currency_code is not null
      or coalesce(p_owner_approval_required,false) or p_official_priority is not null then
      raise exception using errcode='42501',message='MAINTENANCE_ROLE_DENIED';
    end if;
  end if;
  if v_request.status not in ('new','triaged','canceled') then
    raise exception using errcode='23514',message='MAINTENANCE_REQUEST_NOT_ELIGIBLE';
  end if;

  if p_vendor_id is not null and not exists(
    select 1 from public.vendors v where v.id=p_vendor_id and v.organization_id=p_organization_id and v.status='active'
  ) then raise exception using errcode='P0002',message='VENDOR_NOT_FOUND'; end if;

  if p_estimated_cost_minor is not null then
    select b.* into v_book from public.accounting_books b
    join public.properties p on p.accounting_book_id=b.id
    where p.id=v_request.property_id and b.organization_id=p_organization_id;
    if not found or p_currency_code<>v_book.functional_currency_code then
      raise exception using errcode='23514',message='WORK_ORDER_CURRENCY_MISMATCH';
    end if;
  end if;

  select case
    when coalesce(o.settings->>'work_order_owner_approval_threshold_minor','')~'^[0-9]+$'
      then (o.settings->>'work_order_owner_approval_threshold_minor')::bigint
    else null end
  into v_threshold from public.organizations o where o.id=p_organization_id;
  v_owner_approval_required := coalesce(p_owner_approval_required,false)
    or (v_threshold is not null and p_estimated_cost_minor is not null and p_estimated_cost_minor>v_threshold);
  v_owner_approval_status := case when v_owner_approval_required then 'pending' else null end;
  v_status := case when p_vendor_id is not null then 'assigned' else 'draft' end;
  v_public_reference := 'WO-'||upper(substr(replace(v_work_order_id::text,'-',''),1,12));

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'maintenanceRequestId',p_maintenance_request_id,'vendorId',p_vendor_id,'scope',trim(p_scope),
    'scheduledStart',p_scheduled_start,'scheduledEnd',p_scheduled_end,
    'estimatedCostMinor',p_estimated_cost_minor,'currencyCode',p_currency_code,
    'ownerApprovalRequired',p_owner_approval_required,'officialPriority',p_official_priority
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='CreateAndAssignWorkOrder' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if exists(select 1 from public.work_orders w where w.maintenance_request_id=v_request.id and w.status not in ('closed','canceled')) then
    raise exception using errcode='23514',message='WORK_ORDER_ALREADY_EXISTS';
  end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor_id,'CreateAndAssignWorkOrder',p_idempotency_key,v_request_hash,now()+interval '24 hours');
  insert into public.work_orders(
    id,organization_id,maintenance_request_id,property_id,unit_id,vendor_id,public_reference,status,scope,
    scheduled_start,scheduled_end,estimated_cost_minor,currency_code,owner_approval_required,owner_approval_status,created_by
  ) values (
    v_work_order_id,p_organization_id,v_request.id,v_request.property_id,v_request.unit_id,p_vendor_id,v_public_reference,v_status,trim(p_scope),
    p_scheduled_start,p_scheduled_end,p_estimated_cost_minor,p_currency_code,v_owner_approval_required,v_owner_approval_status,v_actor_id
  );
  update public.maintenance_requests set status='triaged',priority=coalesce(p_official_priority::public.maintenance_priority,priority) where id=v_request.id;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor_id,'user','work_order.created','work_order',v_work_order_id,v_correlation_id,
    jsonb_build_object('publicReference',v_public_reference,'status',v_status,'vendorId',p_vendor_id,'ownerApprovalRequired',v_owner_approval_required));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'work_order.created','work_order',v_work_order_id,v_correlation_id,
    jsonb_build_object('workOrderId',v_work_order_id,'maintenanceRequestId',v_request.id,'propertyId',v_request.property_id,'status',v_status));
  if p_vendor_id is not null then
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'work_order.assigned','work_order',v_work_order_id,v_correlation_id,
      jsonb_build_object('workOrderId',v_work_order_id,'vendorId',p_vendor_id));
  end if;
  if v_owner_approval_required then
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'owner_approval.requested','work_order',v_work_order_id,v_correlation_id,
      jsonb_build_object('workOrderId',v_work_order_id,'approvalType','work_order_estimate','estimatedCostMinor',p_estimated_cost_minor));
  end if;

  v_response := jsonb_build_object('workOrderId',v_work_order_id,'publicReference',v_public_reference,'status',v_status,'ownerApprovalStatus',v_owner_approval_status);
  update private.idempotency_records r
  set state='completed',response_status=201,response_body=v_response,resource_type='work_order',resource_id=v_work_order_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor_id
    and r.route='CreateAndAssignWorkOrder' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;


-- Body copied from 20261122152949; only the authorization block changed.
create or replace function public.transition_work_order(
  p_work_order_id uuid,
  p_expected_version integer,
  p_transition text,
  p_reason text,
  p_scheduled_start timestamptz,
  p_scheduled_end timestamptz,
  p_actual_cost_minor bigint,
  p_completion_summary text,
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
  v_work_order public.work_orders%rowtype;
  v_evidence_ids uuid[] := coalesce(p_evidence_document_ids,array[]::uuid[]);
  v_evidence_required boolean;
  v_new_status public.work_order_status;
  v_approval_required boolean;
  v_approval_status text;
  v_approval_round integer;
  v_cost_for_review bigint;
  v_currency_code text;
  v_request_hash text;
  v_previous private.idempotency_records%rowtype;
  v_correlation_id uuid := gen_random_uuid();
  v_response jsonb;
begin
  if v_actor_id is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) not between 8 and 200 then
    raise exception using errcode='23514',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_expected_version is null or p_expected_version<1 then
    raise exception using errcode='23514',message='INVALID_EXPECTED_VERSION';
  end if;
  if p_transition not in ('assign_in_house','accept','schedule','start','complete','close','cancel') then
    raise exception using errcode='23514',message='INVALID_TRANSITION';
  end if;

  select * into v_work_order from public.work_orders w where w.id=p_work_order_id for update;
  if not found then raise exception using errcode='P0002',message='WORK_ORDER_NOT_FOUND'; end if;
  if not private.has_property_access(v_work_order.property_id,'maintenance.manage') then
    -- A technician moves their own in-house job forward. Cancelling, closing, speaking for a vendor
    -- and entering a cost stay with whoever dispatches the work.
    if not private.can_work_maintenance_request(v_work_order.maintenance_request_id) then
      raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
    end if;
    if v_work_order.vendor_id is not null or p_actual_cost_minor is not null
      or p_transition not in ('assign_in_house','schedule','start','complete') then
      raise exception using errcode='42501',message='MAINTENANCE_ROLE_DENIED';
    end if;
  end if;

  v_request_hash := encode(sha256(convert_to(jsonb_build_object(
    'workOrderId',p_work_order_id,'expectedVersion',p_expected_version,'transition',p_transition,'reason',p_reason,
    'scheduledStart',p_scheduled_start,'scheduledEnd',p_scheduled_end,'actualCostMinor',p_actual_cost_minor,
    'completionSummary',p_completion_summary,'evidenceDocumentIds',to_jsonb(v_evidence_ids)
  )::text,'UTF8')),'hex');
  select * into v_previous from private.idempotency_records r
  where r.organization_id=v_work_order.organization_id and r.actor_user_id=v_actor_id
    and r.route='TransitionWorkOrder' and r.idempotency_key=p_idempotency_key;
  if found then
    if v_previous.request_hash<>v_request_hash then raise exception using errcode='23505',message='IDEMPOTENCY_CONFLICT'; end if;
    if v_previous.state='completed' then return v_previous.response_body; end if;
    raise exception using errcode='40001',message='COMMAND_IN_PROGRESS';
  end if;

  if v_work_order.status in ('closed','canceled') then raise exception using errcode='23514',message='WORK_ORDER_ALREADY_CLOSED'; end if;
  if v_work_order.version<>p_expected_version then raise exception using errcode='40001',message='WORK_ORDER_VERSION_CONFLICT'; end if;

  v_approval_required := v_work_order.owner_approval_required;
  v_approval_status := v_work_order.owner_approval_status;
  v_approval_round := v_work_order.owner_approval_round;
  v_currency_code := v_work_order.currency_code;

  if p_transition='assign_in_house' then
    if v_work_order.status<>'draft' or v_work_order.vendor_id is not null then
      raise exception using errcode='23514',message='IN_HOUSE_ASSIGNMENT_UNAVAILABLE';
    end if;
    v_new_status := 'accepted';
  elsif p_transition='accept' then
    if v_work_order.status<>'assigned' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    v_new_status := 'accepted';
  elsif p_transition='schedule' then
    if v_work_order.status<>'accepted' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    if p_scheduled_start is null or p_scheduled_end is null or p_scheduled_end<=p_scheduled_start then
      raise exception using errcode='23514',message='INVALID_SCHEDULE_WINDOW';
    end if;
    v_new_status := 'scheduled';
  elsif p_transition='start' then
    if v_work_order.status<>'scheduled' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    v_new_status := 'in_progress';
  elsif p_transition='complete' then
    if v_work_order.status<>'in_progress' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    if length(trim(coalesce(p_completion_summary,''))) not between 3 and 4000 then
      raise exception using errcode='23514',message='COMPLETION_SUMMARY_REQUIRED';
    end if;
    if cardinality(v_evidence_ids)>10 or cardinality(v_evidence_ids)<>(select count(distinct id) from unnest(v_evidence_ids) id) then
      raise exception using errcode='23514',message='INVALID_EVIDENCE';
    end if;
    select case when coalesce(o.settings->>'work_order_completion_evidence_required','true')='false' then false else true end
    into v_evidence_required from public.organizations o where o.id=v_work_order.organization_id;
    if v_evidence_required and cardinality(v_evidence_ids)=0 then
      raise exception using errcode='23514',message='COMPLETION_EVIDENCE_REQUIRED';
    end if;
    if cardinality(v_evidence_ids)>0 then
      perform 1 from public.documents d where d.id=any(v_evidence_ids) order by d.id for update;
      if cardinality(v_evidence_ids)<>(
        select count(distinct d.id)
        from public.documents d join public.document_versions dv on dv.document_id=d.id and dv.organization_id=d.organization_id
        where d.id=any(v_evidence_ids) and d.organization_id=v_work_order.organization_id
          and d.property_id=v_work_order.property_id and d.document_type='work_order_evidence' and d.status='active'
          and dv.upload_status='clean'
      ) then raise exception using errcode='23514',message='EVIDENCE_NOT_AVAILABLE'; end if;
    end if;
    if p_actual_cost_minor is not null and p_actual_cost_minor not between 0 and 9007199254740991 then
      raise exception using errcode='22023',message='INVALID_COST_AMOUNT';
    end if;
    if p_actual_cost_minor is not null then
      select b.functional_currency_code::text into v_currency_code
        from public.properties p join public.accounting_books b
          on b.id=p.accounting_book_id and b.organization_id=p.organization_id
       where p.id=v_work_order.property_id and p.organization_id=v_work_order.organization_id;
      if not found or (v_work_order.estimated_cost_minor is not null
        and v_work_order.currency_code is distinct from v_currency_code) then
        raise exception using errcode='23514',message='WORK_ORDER_COST_CURRENCY_MISMATCH';
      end if;
    end if;

    v_cost_for_review := coalesce(p_actual_cost_minor,v_work_order.actual_cost_minor,v_work_order.estimated_cost_minor);
    v_approval_required := v_approval_required or coalesce(
      v_cost_for_review>private.work_order_owner_threshold(v_work_order.organization_id),false
    );
    if v_approval_required then
      perform private.lock_authority_write('property_ownership',v_work_order.property_id);
      v_approval_status := private.work_order_cost_approval_state(v_work_order,v_cost_for_review,v_currency_code);
      if v_approval_status='uncovered' then
        v_approval_round := private.open_work_order_cost_approval_round(v_work_order,v_cost_for_review,
          case when v_cost_for_review is not null then v_currency_code end,v_actor_id,v_correlation_id);
        v_approval_status := 'pending';
      end if;
    end if;
    v_new_status := case when v_approval_required and v_approval_status is distinct from 'approved'
      then 'awaiting_approval' else 'completed' end;
  elsif p_transition='close' then
    if v_work_order.status<>'completed' then raise exception using errcode='23514',message='INVALID_TRANSITION'; end if;
    v_new_status := 'closed';
  elsif p_transition='cancel' then
    if v_work_order.status not in ('draft','assigned','accepted','scheduled','in_progress','awaiting_approval') then
      raise exception using errcode='23514',message='INVALID_TRANSITION';
    end if;
    if length(trim(coalesce(p_reason,''))) not between 3 and 1000 then raise exception using errcode='23514',message='CANCEL_REASON_REQUIRED'; end if;
    v_new_status := 'canceled';
    v_approval_status := null;
    update public.owner_approval_requests set status='canceled',version=version+1
      where work_order_id=v_work_order.id and status='pending';
  end if;

  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (v_work_order.organization_id,v_actor_id,'TransitionWorkOrder',p_idempotency_key,v_request_hash,now()+interval '24 hours');

  update public.work_orders set
    status=v_new_status,
    version=version+1,
    owner_approval_required=v_approval_required,
    owner_approval_status=v_approval_status,
    owner_approval_round=v_approval_round,
    currency_code=v_currency_code,
    scheduled_start=case when p_transition='schedule' then p_scheduled_start else scheduled_start end,
    scheduled_end=case when p_transition='schedule' then p_scheduled_end else scheduled_end end,
    started_at=case when p_transition='start' then now() else started_at end,
    completed_at=case when p_transition='complete' and v_new_status='completed' then now() else completed_at end,
    completion_summary=case when p_transition='complete' then trim(p_completion_summary) else completion_summary end,
    actual_cost_minor=case when p_transition='complete' then coalesce(p_actual_cost_minor,actual_cost_minor) else actual_cost_minor end,
    canceled_reason=case when p_transition='cancel' then trim(p_reason) else canceled_reason end
  where id=p_work_order_id;

  if p_transition='complete' and cardinality(v_evidence_ids)>0 then
    insert into private.work_order_evidence(organization_id,work_order_id,document_id)
    select v_work_order.organization_id,p_work_order_id,id from unnest(v_evidence_ids) id
    on conflict do nothing;
  end if;

  update public.maintenance_requests set
    status=(case v_new_status
      when 'accepted' then 'triaged'::public.maintenance_status
      when 'scheduled' then 'scheduled'::public.maintenance_status
      when 'in_progress' then 'in_progress'::public.maintenance_status
      when 'awaiting_approval' then 'awaiting_approval'::public.maintenance_status
      when 'completed' then 'completed'::public.maintenance_status
      when 'closed' then 'closed'::public.maintenance_status
      when 'canceled' then 'canceled'::public.maintenance_status
      else status end),
    closed_at=case when v_new_status in ('closed','canceled') then now() else closed_at end
  where id=v_work_order.maintenance_request_id;

  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
  values (v_work_order.organization_id,v_actor_id,'user','work_order.status_changed','work_order',p_work_order_id,v_correlation_id,
    jsonb_build_object('status',v_work_order.status),jsonb_build_object('status',v_new_status,'transition',p_transition,
      'ownerApprovalStatus',v_approval_status,'ownerApprovalRound',v_approval_round));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (v_work_order.organization_id,'work_order.status_changed','work_order',p_work_order_id,v_correlation_id,
    jsonb_build_object('workOrderId',p_work_order_id,'from',v_work_order.status,'to',v_new_status,'actorType','user'));
  if v_new_status='completed' then
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (v_work_order.organization_id,'work_order.completed','work_order',p_work_order_id,v_correlation_id,
      jsonb_build_object('workOrderId',p_work_order_id,'maintenanceRequestId',v_work_order.maintenance_request_id));
  end if;

  v_response := jsonb_build_object('workOrderId',p_work_order_id,'status',v_new_status,'version',v_work_order.version+1);
  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='work_order',resource_id=p_work_order_id,completed_at=now()
  where r.organization_id=v_work_order.organization_id and r.actor_user_id=v_actor_id
    and r.route='TransitionWorkOrder' and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;


-- Body copied from 20261218150000; only the authorization block changed.
create or replace function public.set_work_order_resident_note(
  p_organization_id uuid,p_work_order_id uuid,p_note text,p_idempotency_key text
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_work public.work_orders%rowtype;
  v_note text:=nullif(btrim(regexp_replace(coalesce(p_note,''),'\r\n?','\n','g')),'');
  v_hash text;
  v_existing private.idempotency_records%rowtype;
  v_correlation uuid:=gen_random_uuid();
  v_changed boolean;
  v_response jsonb;
begin
  if v_actor is null then raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED'; end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode='22023',message='INVALID_IDEMPOTENCY_KEY';
  end if;
  if p_organization_id is null or p_work_order_id is null then
    raise exception using errcode='22023',message='INVALID_RESIDENT_NOTE';
  end if;
  if v_note is not null and char_length(v_note)>1000 then
    raise exception using errcode='22023',message='INVALID_RESIDENT_NOTE';
  end if;
  select * into v_work from public.work_orders w
  where w.organization_id=p_organization_id and w.id=p_work_order_id for update;
  if not found then raise exception using errcode='P0002',message='WORK_ORDER_NOT_FOUND'; end if;
  if not private.has_property_access(v_work.property_id,'maintenance.manage')
    and not (v_work.vendor_id is null and private.can_work_maintenance_request(v_work.maintenance_request_id)) then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;

  v_hash:=encode(sha256(convert_to(jsonb_build_object(
    'organizationId',p_organization_id,'workOrderId',p_work_order_id,'note',v_note)::text,'UTF8')),'hex');
  select * into v_existing from private.idempotency_records r
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='SetWorkOrderResidentNote'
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
  -- Guards on current state run after the replay short-circuit.
  if v_work.status='canceled' then
    raise exception using errcode='23514',message='WORK_ORDER_NOT_ELIGIBLE';
  end if;
  insert into private.idempotency_records(organization_id,actor_user_id,route,idempotency_key,request_hash,expires_at)
  values (p_organization_id,v_actor,'SetWorkOrderResidentNote',p_idempotency_key,v_hash,now()+interval '24 hours');

  v_changed:=v_work.resident_note is distinct from v_note;
  if v_changed then
    update public.work_orders
    set resident_note=v_note,resident_note_updated_at=now(),resident_note_updated_by=v_actor
    where organization_id=p_organization_id and id=p_work_order_id;
    insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,before_data,after_data)
    values (p_organization_id,v_actor,'user','work_order.resident_note_set','work_order',p_work_order_id,v_correlation,
      jsonb_build_object('residentNote',v_work.resident_note),jsonb_build_object('residentNote',v_note));
    insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values (p_organization_id,'work_order.resident_note_set','work_order',p_work_order_id,v_correlation,
      jsonb_build_object('workOrderId',p_work_order_id,'maintenanceRequestId',v_work.maintenance_request_id,'cleared',v_note is null));
  end if;

  v_response:=jsonb_build_object('workOrderId',p_work_order_id,'residentNote',v_note,
    'updatedAt',case when v_changed then now() else v_work.resident_note_updated_at end,'changed',v_changed);
  update private.idempotency_records r
  set state='completed',response_status=200,response_body=v_response,resource_type='work_order',resource_id=p_work_order_id,completed_at=now()
  where r.organization_id=p_organization_id and r.actor_user_id=v_actor and r.route='SetWorkOrderResidentNote'
    and r.idempotency_key=p_idempotency_key;
  return v_response;
end;
$$;


-- 6. Completion photos ---------------------------------------------------------------------------

-- Body copied from 20260723090000; only the work_order branch changed.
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


-- The uploader may always learn whether their own file passed the scan. The page that completes a
-- job polls this; reading document_versions directly needs documents.read at the property, which a
-- technician does not have and should not need.
create function public.get_uploaded_document_scan_states(p_document_ids uuid[])
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'documentId',latest.document_id,'filename',latest.original_filename,'uploadStatus',latest.upload_status
  ) order by latest.document_id),'[]'::jsonb)
  from (
    select distinct on (dv.document_id) dv.document_id,dv.original_filename,dv.upload_status
    from public.documents d
    join public.document_versions dv on dv.organization_id=d.organization_id and dv.document_id=d.id
    where (select auth.uid()) is not null and d.created_by=(select auth.uid())
      and d.id=any(coalesce(p_document_ids,array[]::uuid[]))
      and cardinality(coalesce(p_document_ids,array[]::uuid[]))<=50
    order by dv.document_id,dv.version_number desc
  ) latest
$$;
revoke all on function public.get_uploaded_document_scan_states(uuid[]) from public,anon;
grant execute on function public.get_uploaded_document_scan_states(uuid[]) to authenticated;

commit;
