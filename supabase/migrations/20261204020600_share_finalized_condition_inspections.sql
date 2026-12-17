begin;

create table private.condition_inspection_deliveries (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references private.tenancy_condition_inspections(id),
  relationship_id uuid not null references public.user_relationships(id),
  recipient_user_id uuid not null references auth.users(id),
  created_by uuid not null references auth.users(id),
  delivered_at timestamptz not null default now(),
  unique (inspection_id,recipient_user_id)
);
create index condition_inspection_deliveries_recipient_idx
  on private.condition_inspection_deliveries(recipient_user_id,delivered_at desc,id desc);

create table private.condition_inspection_responses (
  delivery_id uuid primary key references private.condition_inspection_deliveries(id),
  decision text not null check (decision in ('acknowledged','disagreed')),
  comment text check (comment is null or length(comment) between 1 and 1000),
  operation_id uuid not null,
  recorded_at timestamptz not null default now(),
  check (decision <> 'disagreed' or comment is not null)
);
alter table private.condition_inspection_deliveries enable row level security;
alter table private.condition_inspection_responses enable row level security;
revoke all on private.condition_inspection_deliveries,private.condition_inspection_responses from public,anon,authenticated,service_role;

-- Membership is evaluated at inspection time. The verified personal relationship
-- must still be active, and is pinned to the delivery so a replacement never inherits it.
create function private.condition_inspection_recipients(p_inspection_id uuid)
returns table(relationship_id uuid,user_id uuid,label text)
language sql stable set search_path=''
as $$
  select distinct ur.id,ur.user_id,concat_ws(' ',rp.first_name,rp.last_name)
  from private.tenancy_condition_inspections i
  join public.tenancies t on t.organization_id=i.organization_id and t.id=i.tenancy_id
  join public.household_members hm on hm.organization_id=t.organization_id and hm.household_id=t.household_id
  join public.people rp on rp.organization_id=hm.organization_id and rp.id=hm.person_id
  join public.user_relationships ur on ur.organization_id=hm.organization_id and ur.relationship_id=hm.person_id
    and ur.relationship_type='resident_person' and ur.status='active'
  join auth.users u on u.id=ur.user_id and u.email_confirmed_at is not null
  left join private.tenancy_closeouts co on co.organization_id=t.organization_id and co.tenancy_id=t.id and co.state='returned'
  where i.id=p_inspection_id and i.finalized_at is not null and i.observed_on>=t.possession_start
    and (t.status<>'closed' or co.returned_on>=i.observed_on)
    and hm.starts_on<=i.observed_on and (hm.ends_on is null or hm.ends_on>=i.observed_on);
$$;
revoke all on function private.condition_inspection_recipients(uuid) from public,anon,authenticated,service_role;

create function public.get_condition_inspection_delivery_options(p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if not exists (
    select 1 from private.tenancy_condition_inspections i join public.tenancies t
      on t.organization_id=i.organization_id and t.id=i.tenancy_id
    where i.id=p_inspection_id and i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id
      and i.finalized_at is not null and private.has_property_access(t.property_id,'lease.manage')
  ) then raise exception using errcode='P0002',message='INSPECTION_NOT_FOUND'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('relationshipId',r.relationship_id,'label',r.label,
      'deliveredAt',d.delivered_at,'decision',s.decision,'comment',s.comment,'respondedAt',s.recorded_at) order by r.label,r.relationship_id)
    from (
      select relationship_id,label from private.condition_inspection_recipients(p_inspection_id)
      union
      select ur.id,concat_ws(' ',p.first_name,p.last_name)
      from private.condition_inspection_deliveries prior
      join public.user_relationships ur on ur.id=prior.relationship_id
      join public.people p on p.organization_id=ur.organization_id and p.id=ur.relationship_id
      where prior.inspection_id=p_inspection_id
    ) r
    left join private.condition_inspection_deliveries d on d.inspection_id=p_inspection_id and d.relationship_id=r.relationship_id
    left join private.condition_inspection_responses s on s.delivery_id=d.id
  ),'[]'::jsonb);
end;
$$;
revoke all on function public.get_condition_inspection_delivery_options(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.get_condition_inspection_delivery_options(uuid,uuid,uuid) to authenticated;

create function public.deliver_condition_inspection(p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid,p_relationship_id uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_recipient uuid;
  v_delivery uuid;
begin
  perform private.lock_authority_write('staff',p_organization_id);
  perform public.get_condition_inspection_delivery_options(p_organization_id,p_tenancy_id,p_inspection_id);
  perform 1 from public.user_relationships where id=p_relationship_id and organization_id=p_organization_id for share;
  select r.user_id into v_recipient from private.condition_inspection_recipients(p_inspection_id) r
    where r.relationship_id=p_relationship_id;
  if not found then raise exception using errcode='42501',message='INSPECTION_RECIPIENT_UNAVAILABLE'; end if;
  insert into private.condition_inspection_deliveries(inspection_id,relationship_id,recipient_user_id,created_by)
    values(p_inspection_id,p_relationship_id,v_recipient,auth.uid()) on conflict do nothing returning id into v_delivery;
  if v_delivery is null then
    select id into v_delivery from private.condition_inspection_deliveries
      where inspection_id=p_inspection_id and relationship_id=p_relationship_id and recipient_user_id=v_recipient;
    if v_delivery is null then raise exception using errcode='23505',message='INSPECTION_RECIPIENT_CONFLICT'; end if;
    return v_delivery;
  end if;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(p_organization_id,auth.uid(),'user','condition_inspection.delivered','tenancy_condition_inspection',p_inspection_id,v_delivery,
      jsonb_build_object('deliveryId',v_delivery,'relationshipId',p_relationship_id));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(p_organization_id,'condition_inspection.delivered','tenancy_condition_inspection',p_inspection_id,v_delivery,
      jsonb_build_object('deliveryId',v_delivery));
  return v_delivery;
end;
$$;
revoke all on function public.deliver_condition_inspection(uuid,uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.deliver_condition_inspection(uuid,uuid,uuid,uuid) to authenticated;

create function private.can_read_condition_inspection_delivery(p_delivery_id uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from private.condition_inspection_deliveries d
    join lateral private.condition_inspection_recipients(d.inspection_id) r
      on r.relationship_id=d.relationship_id and r.user_id=d.recipient_user_id
    where d.id=p_delivery_id and d.recipient_user_id=auth.uid()
  );
$$;
revoke all on function private.can_read_condition_inspection_delivery(uuid) from public,anon,authenticated,service_role;

create function public.list_my_condition_inspections(p_before_at timestamptz default null,p_before_id uuid default null)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('deliveryId',p.id,'purpose',p.purpose,
    'observedOn',p.observed_on,'deliveredAt',p.delivered_at) order by p.delivered_at desc,p.id desc),'[]'::jsonb)
  from (
    select d.id,d.delivered_at,i.purpose,i.observed_on
    from private.condition_inspection_deliveries d join private.tenancy_condition_inspections i on i.id=d.inspection_id
    where d.recipient_user_id=auth.uid() and private.can_read_condition_inspection_delivery(d.id)
      and (p_before_at is null and p_before_id is null or (d.delivered_at,d.id)<(p_before_at,p_before_id))
    order by d.delivered_at desc,d.id desc limit 26
  ) p;
$$;
revoke all on function public.list_my_condition_inspections(timestamptz,uuid) from public,anon,service_role;
grant execute on function public.list_my_condition_inspections(timestamptz,uuid) to authenticated;

create function public.get_my_condition_inspection(p_delivery_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('deliveryId',d.id,'purpose',i.purpose,'observedOn',i.observed_on,'deliveredAt',d.delivered_at,
    'checklist',i.checklist,'notes',i.notes,'decision',s.decision,'comment',s.comment,'respondedAt',s.recorded_at)
  from private.condition_inspection_deliveries d join private.tenancy_condition_inspections i on i.id=d.inspection_id
  left join private.condition_inspection_responses s on s.delivery_id=d.id
  where d.id=p_delivery_id and private.can_read_condition_inspection_delivery(d.id);
$$;
revoke all on function public.get_my_condition_inspection(uuid) from public,anon,service_role;
grant execute on function public.get_my_condition_inspection(uuid) to authenticated;

create function public.respond_to_condition_inspection(p_delivery_id uuid,p_decision text,p_comment text,p_operation_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  v_comment text:=nullif(trim(p_comment),'');
  v_response private.condition_inspection_responses%rowtype;
  v_inspection private.tenancy_condition_inspections%rowtype;
begin
  perform 1 from public.user_relationships ur join private.condition_inspection_deliveries d on d.relationship_id=ur.id
    where d.id=p_delivery_id and d.recipient_user_id=auth.uid() for share of ur;
  if not private.can_read_condition_inspection_delivery(p_delivery_id) then
    raise exception using errcode='P0002',message='INSPECTION_NOT_FOUND';
  end if;
  if p_decision is null or p_decision not in ('acknowledged','disagreed') or p_operation_id is null
    or length(v_comment)>1000 or (p_decision='disagreed' and v_comment is null) then
    raise exception using errcode='22023',message='INSPECTION_RESPONSE_INVALID';
  end if;
  insert into private.condition_inspection_responses(delivery_id,decision,comment,operation_id)
    values(p_delivery_id,p_decision,v_comment,p_operation_id) on conflict do nothing;
  if not found then
    select * into strict v_response from private.condition_inspection_responses where delivery_id=p_delivery_id;
    if v_response.operation_id=p_operation_id and v_response.decision=p_decision
      and v_response.comment is not distinct from v_comment then return; end if;
    raise exception using errcode='23505',message='INSPECTION_ALREADY_ANSWERED';
  end if;
  select i.* into strict v_inspection from private.tenancy_condition_inspections i
    join private.condition_inspection_deliveries d on d.inspection_id=i.id where d.id=p_delivery_id;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
    values(v_inspection.organization_id,auth.uid(),'user','condition_inspection.responded','tenancy_condition_inspection',v_inspection.id,
      p_operation_id,jsonb_build_object('deliveryId',p_delivery_id,'decision',p_decision));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
    values(v_inspection.organization_id,'condition_inspection.responded','tenancy_condition_inspection',v_inspection.id,
      p_operation_id,jsonb_build_object('deliveryId',p_delivery_id,'decision',p_decision));
end;
$$;
revoke all on function public.respond_to_condition_inspection(uuid,text,text,uuid) from public,anon,service_role;
grant execute on function public.respond_to_condition_inspection(uuid,text,text,uuid) to authenticated;

commit;
