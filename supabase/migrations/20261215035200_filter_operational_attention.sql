begin;

create function private.read_operational_attention_page(
  p_organization_id uuid,p_filter text,p_after_due_on date,p_after_kind text,
  p_after_resource_id uuid,p_after_filter text
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_result jsonb;
  v_cursor_available boolean;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_filter is null or p_filter not in ('all','overdue','waiting') then
    raise exception using errcode='22023',message='INVALID_ATTENTION_FILTER';
  end if;
  if (p_after_resource_id is null and (p_after_kind is not null or p_after_due_on is not null or p_after_filter is not null))
    or (p_after_resource_id is not null and (p_after_kind is null or p_after_filter is distinct from p_filter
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
          exists (select 1 from public.rental_tour_requests t
            where t.organization_id=s.organization_id and t.property_id=s.property_id
              and t.id=s.resource_id and (t.status='requested' or (t.status='confirmed' and t.renter_change_pending
                and t.confirmed_start_at>statement_timestamp())))
          or (select m.author_key from private.rental_prospect_messages m
            where m.organization_id=s.organization_id and m.case_kind='tour' and m.case_id=s.resource_id
            order by m.created_at desc,m.id desc limit 1)='renter'))
        or (select m.sender_type from public.messages m
        where m.organization_id=s.organization_id and m.conversation_id=s.resource_id
        order by m.sent_at desc,m.id desc limit 1) in ('resident','owner'))

    union all

    -- Appointments retain their existing lease scope and are read-only follow-up subjects.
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
  ), classified as (
    select s.*,pr.name as property_name,
      case when s.kind='inspection_appointment' then s.starts_at<statement_timestamp()
        else coalesce(s.due_on<(now() at time zone coalesce(tz.name,'UTC'))::date,false) end as overdue
    from scoped s join public.properties pr on pr.id=s.property_id and pr.organization_id=s.organization_id
    left join pg_catalog.pg_timezone_names tz on tz.name=pr.time_zone
  ), filtered as materialized (
    select c.* from classified c
    where p_filter='all' or (p_filter='overdue' and c.overdue) or (p_filter='waiting' and c.waiting_reason is not null)
  ), cursor_scope as (
    select p_after_resource_id is null or exists (
      select 1 from filtered f where f.kind=p_after_kind and f.resource_id=p_after_resource_id
        and f.due_on is not distinct from p_after_due_on
    ) as available
  ), page as (
    select q.*,coalesce(q.due_on,'infinity'::date) as sort_date from filtered q
    where (select available from cursor_scope) and (p_after_resource_id is null
      or (coalesce(q.due_on,'infinity'::date),q.kind,q.resource_id) >
        (coalesce(p_after_due_on,'infinity'::date),p_after_kind,p_after_resource_id))
    order by sort_date,q.kind,q.resource_id limit 31
  ), visible as (
    select p.*,names.label as assignee from page p
    left join lateral (
      select a.label from private.operational_follow_up_candidates(p_organization_id,p.property_id,p.permission_codes) a
      where a.membership_id=case when p.follow_up_id is not null or p.kind='inspection_appointment' then p.assignee_membership_id
        else private.default_operational_follow_up_assignee(p_organization_id,p.property_id,p.permission_codes) end
    ) names on true
    order by p.sort_date,p.kind,p.resource_id limit 30
  )
  select (select available from cursor_scope),jsonb_build_object(
    'count',(select count(*) from filtered),
    'hasMore',(select count(*)>30 from page),
    'items',coalesce(jsonb_agg(jsonb_build_object('kind',v.kind,'resourceId',v.resource_id,'requestId',v.request_id,
      'label',v.label,'unitId',v.unit_id,'propertyName',v.property_name,'assigneeLabel',v.assignee,'dueOn',v.due_on,
      'waitingReason',v.waiting_reason,'overdue',v.overdue
    ) || case when v.kind='inspection_appointment' then jsonb_build_object(
      'tenancyId',v.tenancy_id,'scheduledLocal',to_char(v.scheduled_local,'YYYY-MM-DD"T"HH24:MI'),
      'timeZone',v.appointment_time_zone,'startsAt',v.starts_at,
      'assignmentEnded',v.assignee_membership_id is not null and v.assignee is null
    ) else '{}'::jsonb end order by v.sort_date,v.kind,v.resource_id),'[]'::jsonb))
  into v_cursor_available,v_result from visible v;
  if not v_cursor_available then raise exception using errcode='22023',message='INVALID_ATTENTION_CURSOR'; end if;
  return v_result;
end;
$$;
revoke all on function private.read_operational_attention_page(uuid,text,date,text,uuid,text)
  from public,anon,authenticated,service_role;

create or replace function public.get_operational_attention_page(
  p_organization_id uuid,p_after_due_on date default null,p_after_kind text default null,
  p_after_resource_id uuid default null
)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  return private.read_operational_attention_page(p_organization_id,'all',p_after_due_on,p_after_kind,p_after_resource_id,
    case when p_after_resource_id is not null then 'all' end);
end;
$$;

create function public.get_filtered_operational_attention_page(
  p_organization_id uuid,p_filter text,p_after_due_on date default null,p_after_kind text default null,
  p_after_resource_id uuid default null,p_after_filter text default null
)
returns jsonb language sql security definer set search_path='' as $$
  select private.read_operational_attention_page(p_organization_id,p_filter,p_after_due_on,p_after_kind,
    p_after_resource_id,p_after_filter);
$$;
revoke all on function public.get_filtered_operational_attention_page(uuid,text,date,text,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.get_filtered_operational_attention_page(uuid,text,date,text,uuid,text) to authenticated;

commit;
