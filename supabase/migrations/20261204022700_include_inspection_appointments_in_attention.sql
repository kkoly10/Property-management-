begin;

create or replace function public.get_operational_attention_page(
  p_organization_id uuid,p_after_due_on date default null,p_after_kind text default null,
  p_after_resource_id uuid default null
)
returns jsonb
language plpgsql security definer
set search_path=''
as $$
declare
  v_result jsonb;
  v_cursor_available boolean;
begin
  perform private.enter_organization_context(p_organization_id);
  if (p_after_resource_id is null and (p_after_kind is not null or p_after_due_on is not null))
    or (p_after_resource_id is not null and (p_after_kind is null
      or p_after_kind not in ('work_order','conversation','inquiry','tour','inspection_appointment'))) then
    raise exception using errcode='22023',message='INVALID_ATTENTION_CURSOR';
  end if;
  with scoped as materialized (
    select s.kind,s.resource_id,s.organization_id,s.property_id,s.permission_codes,s.label,s.request_id,s.unit_id,
      f.id as follow_up_id,f.due_on,f.waiting_reason,f.assignee_membership_id,
      null::uuid as tenancy_id,null::timestamp as scheduled_local,null::text as appointment_time_zone,null::timestamptz as starts_at
    from private.operational_follow_up_subjects s
    left join private.operational_follow_ups f on f.organization_id=s.organization_id
      and (f.work_order_id=s.resource_id and s.kind='work_order'
        or f.conversation_id=s.resource_id and s.kind='conversation'
        or f.inquiry_id=s.resource_id and s.kind='inquiry' or f.tour_id=s.resource_id and s.kind='tour')
    where s.organization_id=p_organization_id and s.is_open
      and private.can_manage_operational_follow_up(s.property_id,s.permission_codes)
      and (s.kind in ('work_order','inquiry') or f.id is not null
        or (s.kind='tour' and (
          -- Verification opens a scheduling decision even before either party sends a message.
          exists (select 1 from public.rental_tour_requests t
            where t.organization_id=s.organization_id and t.property_id=s.property_id
              and t.id=s.resource_id and t.status='requested')
          or (select m.author_key from private.rental_prospect_messages m
            where m.organization_id=s.organization_id and m.case_kind='tour' and m.case_id=s.resource_id
            order by m.created_at desc,m.id desc limit 1)='renter'))
        or (select m.sender_type from public.messages m
        where m.organization_id=s.organization_id and m.conversation_id=s.resource_id
        order by m.sent_at desc,m.id desc limit 1) in ('resident','owner'))

    union all

    -- Appointments already have a schedule, scope and assignee. Read them here
    -- without making them writable subjects of record_operational_follow_up.
    select 'inspection_appointment',a.id,a.organization_id,t.property_id,array['lease.manage'],
      case a.purpose when 'move_in' then 'Move-in inspection appointment'
        when 'periodic' then 'Periodic inspection appointment' else 'Move-out inspection appointment' end,
      null::uuid,t.unit_id,null::uuid,a.scheduled_local::date,null::text,a.assignee_membership_id,
      t.id,a.scheduled_local,a.time_zone,a.starts_at
    from private.tenancy_condition_inspection_appointments a
    join public.tenancies t on t.organization_id=a.organization_id and t.id=a.tenancy_id
    join public.organizations o on o.id=a.organization_id and o.customer_path='property_manager'
    join private.workspace_work_admission admission on admission.organization_id=a.organization_id and not admission.is_closed
    where a.organization_id=p_organization_id and a.status='scheduled'
      and private.has_property_access(t.property_id,'lease.manage')
  ), cursor_scope as (
    select p_after_kind is distinct from 'inspection_appointment' or exists (
      select 1 from scoped s where s.kind=p_after_kind and s.resource_id=p_after_resource_id and s.due_on=p_after_due_on
    ) as available
  ), page as (
    select q.*,coalesce(q.due_on,'infinity'::date) as sort_date from scoped q
    where (select available from cursor_scope) and (p_after_resource_id is null
      or (coalesce(q.due_on,'infinity'::date),q.kind,q.resource_id) >
        (coalesce(p_after_due_on,'infinity'::date),p_after_kind,p_after_resource_id))
    order by sort_date,q.kind,q.resource_id limit 31
  ), visible as (
    select p.*,names.label as assignee
    from page p
    left join lateral (
      select a.label from private.operational_follow_up_candidates(p_organization_id,p.property_id,p.permission_codes) a
      where a.membership_id=case when p.follow_up_id is not null or p.kind='inspection_appointment' then p.assignee_membership_id
        else private.default_operational_follow_up_assignee(p_organization_id,p.property_id,p.permission_codes) end
    ) names on true
    order by p.sort_date,p.kind,p.resource_id limit 30
  )
  select (select available from cursor_scope),jsonb_build_object(
    'count',(select count(*) from scoped),
    'hasMore',(select count(*)>30 from page),
    'items',coalesce(jsonb_agg(jsonb_build_object('kind',v.kind,'resourceId',v.resource_id,'requestId',v.request_id,
      'label',v.label,'unitId',v.unit_id,'propertyName',pr.name,'assigneeLabel',v.assignee,'dueOn',v.due_on,
      'waitingReason',v.waiting_reason,'overdue',case when v.kind='inspection_appointment' then v.starts_at < statement_timestamp()
        else coalesce(v.due_on < (now() at time zone coalesce(tz.name,'UTC'))::date,false) end
    ) || case when v.kind='inspection_appointment' then jsonb_build_object(
      'tenancyId',v.tenancy_id,'scheduledLocal',to_char(v.scheduled_local,'YYYY-MM-DD"T"HH24:MI'),
      'timeZone',v.appointment_time_zone,'startsAt',v.starts_at,
      'assignmentEnded',v.assignee_membership_id is not null and v.assignee is null
    ) else '{}'::jsonb end order by v.sort_date,v.kind,v.resource_id),'[]'::jsonb))
  into v_cursor_available,v_result from visible v join public.properties pr on pr.id=v.property_id and pr.organization_id=v.organization_id
    left join pg_catalog.pg_timezone_names tz on tz.name=pr.time_zone;
  if not v_cursor_available then raise exception using errcode='22023',message='INVALID_ATTENTION_CURSOR'; end if;
  return v_result;
end;
$$;

commit;
