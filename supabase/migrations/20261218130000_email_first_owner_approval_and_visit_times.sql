begin;

-- Two operational emails were missing (found in the 2026-12-18 pilot walkthrough):
--
-- 1. A work order created with "owner approval required" gets its first approval rows from the
--    work_orders insert trigger, which writes no owner_approval.requested event. Only later rounds
--    (revised estimates, cost review) did, so the most common approval never reached the owner's inbox.
--    work_order.created now also emails the owners of the pending approvals for the order's current
--    round. Approval mail is keyed by the approval row itself, so the two paths can never both mail the
--    same request.
-- 2. Residents heard when work was arranged and when it was done, but not when someone was booked to
--    come into their home. Scheduling a visit (work_order.status_changed to 'scheduled') and moving it
--    (work_order.visit_recorded with action 'reschedule') now email the resident the window, with the
--    property's time zone so the email shows the same local time the portal does. Both events can come
--    from one command, so visit mail is keyed by the command's correlation id: one email per change.
--
-- Everything else in this function is unchanged from 20261218090000.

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
      select w.scheduled_start,w.scheduled_end,p.time_zone into v_work
      from public.work_orders w join public.properties p on p.organization_id=w.organization_id and p.id=w.property_id
      where w.organization_id=new.organization_id and w.maintenance_request_id=v_request_id
        and w.id=coalesce(nullif(new.payload->>'workOrderId','')::uuid,new.aggregate_id);
      perform private.queue_operational_email(new.organization_id,'maintenance_request_update',
        v_request.reported_by_user_id,v_request.locale,
        jsonb_build_object('requestId',v_request.id,'publicReference',v_request.public_reference,'stage',v_stage)
          ||case when v_stage='arranged' and v_work.scheduled_start is not null and v_work.scheduled_end>v_work.scheduled_start
            then jsonb_build_object('scheduledStart',v_work.scheduled_start,'scheduledEnd',v_work.scheduled_end,'timeZone',v_work.time_zone)
            else '{}'::jsonb end,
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
    'work_order.status_changed','work_order.visit_recorded',
    'receipt.generated','payment.failed','charge.posted',
    'owner_approval.requested','owner_statement.finalized','owner_remittance.recorded'
  ))
  execute function private.queue_operational_notifications();

commit;
