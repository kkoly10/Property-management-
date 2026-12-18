begin;

-- Staff had one place to describe finished work, "Completion notes", written for the team and never
-- shown to residents (spec R-06 hides internal notes). Residents saw "Completed" with nothing about what
-- was done. This adds a separate note written FOR the resident:
--
-- * work_orders.resident_note, set by set_work_order_resident_note (maintenance.manage on the property).
--   It may be written before the work is finished -- the completion form saves it just before completing
--   -- but residents see it only once the work order is completed or closed.
-- * It does not bump work_orders.version: it is not part of the work order's state machine, and the
--   completion form saves it right before a transition that expects the current version.
-- * Email: the completion email carries the note when one exists; a note added or changed after
--   completion sends its own "your property team added a note" email. Clearing a note sends nothing.

alter table public.work_orders
  add column if not exists resident_note text
    check (resident_note is null or char_length(resident_note) between 1 and 1000),
  add column if not exists resident_note_updated_at timestamptz,
  add column if not exists resident_note_updated_by uuid references auth.users(id) on delete restrict;

create function public.set_work_order_resident_note(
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
  if not private.has_property_access(v_work.property_id,'maintenance.manage') then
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
revoke all on function public.set_work_order_resident_note(uuid,uuid,text,text) from public,anon;
grant execute on function public.set_work_order_resident_note(uuid,uuid,text,text) to authenticated;

-- The resident's exact read gains the note of the finished work order, and when it was written.
create or replace function public.get_resident_maintenance_detail(p_request_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with scoped_request as (
    select mr.id,mr.organization_id,mr.status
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
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_build_array(private.resident_maintenance_item(id)) from scoped_request),'[]'::jsonb),
    'scheduledVisit',(
      select jsonb_build_object('start',w.scheduled_start,'end',w.scheduled_end)
      from current_work_order w
      where w.status='scheduled' and w.scheduled_end>w.scheduled_start
    ),
    'latestVisitUpdate',(select public.get_resident_work_order_visit_update(id) from scoped_request),
    'completionNote',(select jsonb_build_object('note',n.resident_note,'updatedAt',n.resident_note_updated_at) from finished_note n)
  )
$$;

-- Staff see the note on the request page. Body copied from 20261218090000 with the two note fields added.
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

-- The outbox consumer, unchanged from 20261218130000 except for the resident note: the completion email
-- carries it, and a note added after completion sends its own email.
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
  v_work record;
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
      select w.scheduled_start,w.scheduled_end,p.time_zone,w.resident_note into v_work
      from public.work_orders w join public.properties p on p.organization_id=w.organization_id and p.id=w.property_id
      where w.organization_id=new.organization_id and w.maintenance_request_id=v_request_id
        and w.id=coalesce(nullif(new.payload->>'workOrderId','')::uuid,new.aggregate_id);
      perform private.queue_operational_email(new.organization_id,'maintenance_request_update',
        v_request.reported_by_user_id,v_request.locale,
        jsonb_build_object('requestId',v_request.id,'publicReference',v_request.public_reference,'stage',v_stage)
          ||case when v_stage='arranged' and v_work.scheduled_start is not null and v_work.scheduled_end>v_work.scheduled_start
            then jsonb_build_object('scheduledStart',v_work.scheduled_start,'scheduledEnd',v_work.scheduled_end,'timeZone',v_work.time_zone)
            else '{}'::jsonb end
          ||case when v_stage='completed' and v_work.resident_note is not null
            then jsonb_build_object('residentNote',v_work.resident_note) else '{}'::jsonb end,
        'ops:'||new.id::text||':'||v_request.reported_by_user_id::text);
    end if;
    -- The first approval round is written by the work_orders insert trigger, with no event of its own.
    if new.event_type='work_order.created' then
      for v_approval in
        select a.id,a.owner_entity_id,a.amount_minor,a.currency_code,a.approval_type,p.name as property_name
        from public.work_orders w
        join public.owner_approval_requests a on a.organization_id=w.organization_id and a.work_order_id=w.id
          and a.approval_round=w.owner_approval_round and a.status='pending'
        join public.properties p on p.organization_id=a.organization_id and p.id=a.property_id
        where w.organization_id=new.organization_id and w.id=new.aggregate_id
      loop
        for v_recipient in select * from private.owner_entity_recipients(new.organization_id,v_approval.owner_entity_id) loop
          perform private.queue_operational_email(new.organization_id,'owner_approval_requested',v_recipient.user_id,v_recipient.locale,
            jsonb_build_object('approvalId',v_approval.id,'amountMinor',v_approval.amount_minor,'currencyCode',v_approval.currency_code,
              'approvalType',v_approval.approval_type,'propertyName',v_approval.property_name),
            'owner-approval:'||v_approval.id::text||':'||v_recipient.user_id::text);
        end loop;
      end loop;
    end if;

  when new.event_type='work_order.resident_note_set' then
    -- Only a note on finished work is news; a note saved before completion rides on the completion email.
    if coalesce(new.payload->>'cleared','true')='false' then
      select w.maintenance_request_id,w.status,w.resident_note into v_work
      from public.work_orders w where w.organization_id=new.organization_id and w.id=new.aggregate_id;
      if found and v_work.status in ('completed','closed') and v_work.resident_note is not null then
        select mr.id,mr.public_reference,mr.reported_by_user_id,pr.locale into v_request
        from public.maintenance_requests mr
        join public.profiles pr on pr.user_id=mr.reported_by_user_id and pr.status='active'
        where mr.organization_id=new.organization_id and mr.id=v_work.maintenance_request_id;
        if found and v_request.reported_by_user_id is distinct from v_actor then
          perform private.queue_operational_email(new.organization_id,'maintenance_request_update',
            v_request.reported_by_user_id,v_request.locale,
            jsonb_build_object('requestId',v_request.id,'publicReference',v_request.public_reference,'stage','note',
              'residentNote',v_work.resident_note),
            'ops:'||new.id::text||':'||v_request.reported_by_user_id::text);
        end if;
      end if;
    end if;

  when new.event_type in ('work_order.status_changed','work_order.visit_recorded') then
    -- Only a booked or moved visit is news to the resident; other transitions have their own mail.
    if (new.event_type='work_order.status_changed' and new.payload->>'to'='scheduled')
      or (new.event_type='work_order.visit_recorded' and new.payload->>'action'='reschedule') then
      select w.maintenance_request_id,w.scheduled_start,w.scheduled_end,w.status,p.time_zone into v_work
      from public.work_orders w join public.properties p on p.organization_id=w.organization_id and p.id=w.property_id
      where w.organization_id=new.organization_id and w.id=new.aggregate_id;
      if found and v_work.status='scheduled' and v_work.scheduled_end>v_work.scheduled_start then
        select mr.id,mr.public_reference,mr.reported_by_user_id,pr.locale into v_request
        from public.maintenance_requests mr
        join public.profiles pr on pr.user_id=mr.reported_by_user_id and pr.status='active'
        where mr.organization_id=new.organization_id and mr.id=v_work.maintenance_request_id;
        if found and v_request.reported_by_user_id is distinct from v_actor then
          perform private.queue_operational_email(new.organization_id,'maintenance_request_update',
            v_request.reported_by_user_id,v_request.locale,
            jsonb_build_object('requestId',v_request.id,'publicReference',v_request.public_reference,
              'stage',case new.event_type when 'work_order.visit_recorded' then 'rescheduled' else 'scheduled' end,
              'scheduledStart',v_work.scheduled_start,'scheduledEnd',v_work.scheduled_end,'timeZone',v_work.time_zone),
            'visit:'||new.correlation_id::text||':'||v_request.reported_by_user_id::text);
        end if;
      end if;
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
          'owner-approval:'||v_approval.id::text||':'||v_recipient.user_id::text);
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

drop trigger if exists queue_operational_notifications on private.outbox_events;
create trigger queue_operational_notifications after insert on private.outbox_events
  for each row when (new.event_type in (
    'maintenance_request.submitted','maintenance_request.assigned',
    'work_order.created','work_order.completed','maintenance_request.closed_without_work_order',
    'work_order.status_changed','work_order.visit_recorded','work_order.resident_note_set',
    'receipt.generated','payment.failed','charge.posted',
    'owner_approval.requested','owner_statement.finalized','owner_remittance.recorded'
  ))
  execute function private.queue_operational_notifications();

commit;
