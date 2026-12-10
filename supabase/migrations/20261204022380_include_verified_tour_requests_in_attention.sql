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

commit;
