begin;

create function private.read_rental_unit_activity(
  p_organization_id uuid,p_unit_id uuid,p_after text,p_event text,p_legacy boolean
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_unit public.units%rowtype;
  v_pipeline boolean;
  v_agreements boolean;
  v_page jsonb;
  v_action jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  select u.* into v_unit from public.units u
  join public.properties p on p.id=u.property_id and p.organization_id=u.organization_id
  join public.organizations o on o.id=u.organization_id and o.customer_path='self_managing'
  where u.organization_id=p_organization_id and u.id=p_unit_id and u.archived_at is null
    and u.operational_status='active' and p.archived_at is null and p.status<>'archived';
  if not found then raise exception using errcode='P0002',message='RENTAL_ACTIVITY_UNAVAILABLE'; end if;
  v_pipeline:=private.has_property_access(v_unit.property_id,'lease.manage')
    or private.has_property_access(v_unit.property_id,'property.manage');
  v_agreements:=private.can_manage_rental_agreement(p_organization_id,v_unit.property_id)
    and private.is_agreement_actor_verified(auth.uid());
  if not (v_pipeline or v_agreements) then
    raise exception using errcode='P0002',message='RENTAL_ACTIVITY_UNAVAILABLE';
  end if;
  if p_after is not null and p_event is not null then
    raise exception using errcode='22023',message='INVALID_RENTAL_ACTIVITY_REQUEST';
  end if;
  if p_after !~ '^[0-9a-f]{64}$' or p_event !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('unitId',p_unit_id,'events','[]'::jsonb,'nextAction',null,
      'total',null,'nextKey',null,'invalidCursor',p_after is not null,'event',null);
  end if;

  -- Resolve canonical entity ownership before reading its events. Explicit
  -- labels prevent outbox payloads, audit details, or applicant files leaking.
  with anchors(kind,id,reference,target_id) as (
    select 'inquiry',i.id,i.public_reference,null::uuid from public.rental_inquiries i
      where v_pipeline and i.organization_id=p_organization_id and i.unit_id=p_unit_id
        and i.property_id=v_unit.property_id and i.verified_at is not null
    union all
    select 'tour',t.id,t.public_reference,null::uuid from public.rental_tour_requests t
      where v_pipeline and t.organization_id=p_organization_id and t.unit_id=p_unit_id
        and t.property_id=v_unit.property_id and t.verified_at is not null
    union all
    select 'application',a.id,a.public_reference,null::uuid from public.rental_applications a
      where v_pipeline and a.organization_id=p_organization_id and a.unit_id=p_unit_id
        and a.property_id=v_unit.property_id and a.verified_at is not null
    union all
    select 'agreement',a.id,app.public_reference,a.id from private.rental_agreements a
      left join private.rental_agreement_application_links l on l.agreement_id=a.id and l.organization_id=a.organization_id
      left join public.rental_applications app on app.id=l.application_id and app.organization_id=a.organization_id
        and app.property_id=a.property_id and app.unit_id=a.unit_id and app.verified_at is not null
      where v_agreements and a.organization_id=p_organization_id and a.unit_id=p_unit_id and a.property_id=v_unit.property_id
  ), labels(kind,event_type,label) as (values
    ('inquiry','rental_inquiry.verified','Rental question received'),
    ('inquiry','rental_inquiry.closed','Rental question closed'),
    ('tour','rental_tour.verified','Tour request received'),
    ('tour','rental_tour.confirmed','Tour confirmed'),
    ('tour','rental_tour.rescheduled','Tour rescheduled'),
    ('tour','rental_tour.cancelled','Tour canceled'),
    ('application','rental_application.verified','Application email verified'),
    ('application','rental_application.evidence_submitted','Application submitted for review'),
    ('application','rental_application.evidence_changes_requested','Application update requested'),
    ('application','rental_application.lease_prepared','Lease preparation started'),
    ('application','rental_application.withdrawn','Application withdrawn'),
    ('application','rental_application.closed','Application closed'),
    ('application','rental_application.converted','Tenancy recorded'),
    ('agreement','rental_agreement.issued','Signing request created'),
    ('agreement','rental_agreement.signer_access_claimed','Renter opened signing access'),
    ('agreement','rental_agreement.executed','All parties signed'),
    ('agreement','rental_agreement.filed','Signed agreement filed'),
    ('agreement','rental_agreement.bound_to_tenancy','Agreement linked to tenancy'),
    ('agreement','rental_agreement.declined','Signing request declined'),
    ('agreement','rental_agreement.void','Signing request voided'),
    ('agreement','rental_agreement.expired','Signing request expired')
  ), events as not materialized (
    select e.id,e.occurred_at,a.kind,a.reference,a.target_id,l.label,'outbox'::text as source,1 as source_rank
    from anchors a join private.outbox_events e on e.organization_id=p_organization_id
      and e.aggregate_type='rental_'||a.kind and e.aggregate_id=a.id
    join labels l on l.kind=a.kind and l.event_type=e.event_type
    union all
    -- Signature audit is canonical and also covers older packets without
    -- a signed outbox event. Avoid a duplicate after the new notification job.
    select e.id,e.occurred_at,a.kind,a.reference,a.target_id,'A party signed','signature',2
    from anchors a join audit.audit_events e on e.organization_id=p_organization_id and e.resource_id=a.id
      and e.resource_type='rental_agreement' and e.action_code='rental_agreement.signed'
    where a.kind='agreement'
  ), scoped as not materialized (
    select e.*,case when not p_legacy then encode(sha256(convert_to(
      'crecy:rental-activity:v1:'||e.source||':'||e.id::text,'UTF8')),'hex') end as event_key
    from events e
  ), anchor as (
    select id,occurred_at,source_rank from scoped where event_key=p_after
  ), candidates as (
    select s.* from scoped s
    where p_event is null and (p_after is null or exists (
      select 1 from anchor a where (s.occurred_at,s.id,s.source_rank)<(a.occurred_at,a.id,a.source_rank)
    ))
    order by s.occurred_at desc,s.id desc,s.source_rank desc
    limit (case when p_legacy then 15 else 16 end)
  ), page as (
    select * from candidates order by occurred_at desc,id desc,source_rank desc limit 15
  ), presented as (
    select r.occurred_at,r.id,r.source_rank,jsonb_build_object(
      'occurredAt',r.occurred_at,'kind',r.kind,'label',r.label,
      'reference',case when r.reference ~ '^(INQ|TOUR|APP)-[A-Z0-9]{6,24}$' then r.reference end,'targetId',r.target_id
    ) || case when p_legacy then jsonb_build_object('id',r.id) else jsonb_build_object('eventKey',r.event_key) end as item
    from (
      select * from page
      union all
      select * from scoped where event_key=p_event
    ) r
  )
  select jsonb_build_object(
    'unitId',p_unit_id,
    'events',coalesce((select jsonb_agg(item order by occurred_at desc,id desc,source_rank desc)
      from presented where p_event is null),'[]'::jsonb),
    'total',case when not p_legacy and p_event is null and (p_after is null or exists(select 1 from anchor))
      then (select count(*) from scoped) end,
    'nextKey',case when not p_legacy and (select count(*) from candidates)>15 then (
      select event_key from page order by occurred_at,id,source_rank limit 1
    ) end,
    'invalidCursor',p_after is not null and not exists(select 1 from anchor),
    'event',(select item from presented where p_event is not null)
  ) into v_page;

  if p_event is not null or (v_page->>'invalidCursor')::boolean then
    return v_page || jsonb_build_object('nextAction',null);
  end if;

  -- Pick one live priority. The events remain historical after an item closes.
  with options(priority,id,at,kind,reference,target_id,label) as (
    select 1,a.id,a.closed_at,'agreement',null::text,a.id,
      case when f.agreement_id is null then 'File signed agreement' else 'Continue lease setup' end
    from private.rental_agreements a
    left join private.rental_agreement_filings f on f.agreement_id=a.id and f.organization_id=a.organization_id
    left join private.rental_agreement_application_links l on l.agreement_id=a.id and l.organization_id=a.organization_id
    left join public.rental_applications app on app.id=l.application_id and app.organization_id=a.organization_id
      and app.property_id=a.property_id and app.unit_id=a.unit_id
    where v_agreements and a.organization_id=p_organization_id and a.unit_id=p_unit_id and a.property_id=v_unit.property_id
      and a.status='executed' and f.tenancy_id is null and (l.agreement_id is null or app.status='lease_preparation')
    union all
    select 2,a.id,a.verified_at,'application',a.public_reference,null::uuid,'Review application'
    from public.rental_applications a where v_pipeline and a.organization_id=p_organization_id and a.unit_id=p_unit_id
      and a.property_id=v_unit.property_id and a.verified_at is not null and a.status='submitted'
      and not exists(select 1 from private.rental_application_evidence_packets p
        where p.organization_id=a.organization_id and p.application_id=a.id and p.status not in ('submitted','selected'))
    union all
    select 3,t.id,t.verified_at,'tour',t.public_reference,null::uuid,'Review tour request'
    from public.rental_tour_requests t where v_pipeline and t.organization_id=p_organization_id and t.unit_id=p_unit_id
      and t.property_id=v_unit.property_id and t.verified_at is not null and t.status='requested' and t.cancelled_at is null
    union all
    select 4,i.id,i.verified_at,'inquiry',i.public_reference,null::uuid,'Open rental question'
    from public.rental_inquiries i where v_pipeline and i.organization_id=p_organization_id and i.unit_id=p_unit_id
      and i.property_id=v_unit.property_id and i.verified_at is not null and i.status='open'
  )
  select jsonb_build_object('kind',n.kind,'label',n.label,
    'reference',case when n.reference ~ '^(INQ|TOUR|APP)-[A-Z0-9]{6,24}$' then n.reference end,'targetId',n.target_id)
  into v_action from options n order by n.priority,n.at desc,n.id desc limit 1;
  if p_legacy then
    return jsonb_build_object('unitId',p_unit_id,'events',v_page->'events','nextAction',v_action);
  end if;
  return v_page || jsonb_build_object('nextAction',v_action);
end;
$$;
revoke all on function private.read_rental_unit_activity(uuid,uuid,text,text,boolean)
  from public,anon,authenticated,service_role;

create or replace function public.get_rental_unit_activity(p_organization_id uuid,p_unit_id uuid)
returns jsonb language sql security definer set search_path='' as $$
  select private.read_rental_unit_activity(p_organization_id,p_unit_id,null,null,true);
$$;

create function public.get_rental_unit_activity_page(p_organization_id uuid,p_unit_id uuid,p_after text,p_event text)
returns jsonb language sql security definer set search_path='' as $$
  select private.read_rental_unit_activity(p_organization_id,p_unit_id,p_after,p_event,false);
$$;
revoke all on function public.get_rental_unit_activity_page(uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.get_rental_unit_activity_page(uuid,uuid,text,text) to authenticated;

commit;
