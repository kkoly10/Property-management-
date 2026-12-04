begin;

-- Records the operator's external cancellation decision. An executed agreement
-- and its evidence remain filed, and a release never encodes a physical return.
create table private.tenancy_reservation_releases (
  tenancy_id uuid primary key,
  organization_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  operation_id uuid not null,
  move_in_version integer not null check (move_in_version>=0),
  evidence_reference text not null check (length(evidence_reference) between 1 and 240),
  released_at timestamptz not null default clock_timestamp(),
  foreign key (organization_id,tenancy_id) references public.tenancies(organization_id,id) on delete restrict
);
alter table private.tenancy_reservation_releases enable row level security;
revoke all on private.tenancy_reservation_releases from public,anon,authenticated,service_role;

create function private.may_release_tenancy_reservation(p_organization_id uuid,p_property_id uuid)
returns boolean language sql stable set search_path='' as $$
  select private.has_property_access(p_property_id,'lease.manage') and exists (
    select 1 from public.organization_memberships m
    where m.organization_id=p_organization_id and m.user_id=auth.uid() and m.role_code='org_owner'
      and m.status='active' and m.starts_at<=statement_timestamp()
      and (m.ends_at is null or m.ends_at>statement_timestamp())
  );
$$;
revoke all on function private.may_release_tenancy_reservation(uuid,uuid) from public,anon,authenticated,service_role;

create function public.get_tenancy_reservation_release(p_organization_id uuid,p_tenancy_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'canRelease',private.may_release_tenancy_reservation(t.organization_id,t.property_id)
      and t.status='scheduled' and m.handed_over_on is null,
    'releasedAt',r.released_at,'evidenceReference',r.evidence_reference
  )
  from public.tenancies t
  left join private.tenancy_move_in m on m.organization_id=t.organization_id and m.tenancy_id=t.id
  left join private.tenancy_reservation_releases r on r.organization_id=t.organization_id and r.tenancy_id=t.id
  where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'));
$$;
revoke all on function public.get_tenancy_reservation_release(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_tenancy_reservation_release(uuid,uuid) to authenticated;

create function public.release_unstarted_tenancy_reservation(
  p_organization_id uuid,p_tenancy_id uuid,p_expected_move_in_version integer,
  p_operation_id uuid,p_evidence_reference text,p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_tenancy public.tenancies%rowtype;
  v_move_in private.tenancy_move_in%rowtype;
  v_release private.tenancy_reservation_releases%rowtype;
  v_reference text:=nullif(trim(p_evidence_reference),'');
begin
  perform private.enter_organization_context(p_organization_id);
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then
    raise exception using errcode='42501',message='MFA_REQUIRED';
  end if;
  if p_operation_id is null or p_expected_move_in_version is null or p_expected_move_in_version<0
    or v_reference is null or length(v_reference)>240 or p_confirmed is distinct from true then
    raise exception using errcode='22023',message='RESERVATION_RELEASE_INVALID';
  end if;
  select t.* into v_tenancy from public.tenancies t
  where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and private.may_release_tenancy_reservation(t.organization_id,t.property_id);
  if not found then raise exception using errcode='42501',message='RESERVATION_RELEASE_DENIED'; end if;

  -- Match handover and scheduler lock order. Once locked, reread state and
  -- acquire the membership lock used to serialize authority revocation.
  perform 1 from public.units u where u.organization_id=p_organization_id and u.id=v_tenancy.unit_id for no key update;
  select t.* into strict v_tenancy from public.tenancies t
  where t.organization_id=p_organization_id and t.id=p_tenancy_id for no key update;
  perform 1 from public.organization_memberships m
  where m.organization_id=p_organization_id and m.user_id=v_actor and m.role_code='org_owner'
    and m.status='active' and m.starts_at<=clock_timestamp() and (m.ends_at is null or m.ends_at>clock_timestamp())
  for share;
  if not found or not private.may_release_tenancy_reservation(p_organization_id,v_tenancy.property_id) then
    raise exception using errcode='42501',message='RESERVATION_RELEASE_DENIED';
  end if;
  select r.* into v_release from private.tenancy_reservation_releases r
  where r.organization_id=p_organization_id and r.tenancy_id=p_tenancy_id;
  if found then
    if v_release.operation_id<>p_operation_id or v_release.actor_user_id<>v_actor
      or v_release.move_in_version<>p_expected_move_in_version or v_release.evidence_reference<>v_reference then
      raise exception using errcode='23505',message='RESERVATION_RELEASE_ALREADY_RECORDED';
    end if;
    return jsonb_build_object('tenancyId',p_tenancy_id,'releasedAt',v_release.released_at,'replayed',true);
  end if;
  select m.* into v_move_in from private.tenancy_move_in m
  where m.organization_id=p_organization_id and m.tenancy_id=p_tenancy_id;
  if coalesce(v_move_in.version,0)<>p_expected_move_in_version then
    raise exception using errcode='23505',message='MOVE_IN_VERSION_CONFLICT';
  end if;
  if v_tenancy.status<>'scheduled' or v_move_in.handed_over_on is not null then
    raise exception using errcode='23514',message='RESERVATION_RELEASE_UNAVAILABLE';
  end if;

  perform 1 from public.charge_schedules s
  where s.organization_id=p_organization_id and s.tenancy_id=p_tenancy_id order by s.id for update;
  if exists (select 1 from public.charges c where c.organization_id=p_organization_id and c.tenancy_id=p_tenancy_id)
    or exists (select 1 from public.payments p where p.organization_id=p_organization_id and p.tenancy_id=p_tenancy_id)
    or exists (select 1 from public.journal_entries j where j.organization_id=p_organization_id and j.tenancy_id=p_tenancy_id)
    or exists (select 1 from private.tenancy_deposit_entries d where d.organization_id=p_organization_id and d.tenancy_id=p_tenancy_id) then
    raise exception using errcode='23514',message='RESERVATION_RELEASE_FINANCIAL_REVIEW_REQUIRED';
  end if;

  update public.charge_schedules set status='ended',next_run_on=null,updated_at=now()
  where organization_id=p_organization_id and tenancy_id=p_tenancy_id and status<>'ended';
  update public.leases set status='terminated',updated_at=now()
  where organization_id=p_organization_id and id=v_tenancy.lease_id and status in ('recorded','active');
  update public.tenancies set status='closed',updated_at=now()
  where organization_id=p_organization_id and id=p_tenancy_id;
  insert into private.tenancy_reservation_releases(tenancy_id,organization_id,actor_user_id,operation_id,move_in_version,evidence_reference)
  values (p_tenancy_id,p_organization_id,v_actor,p_operation_id,p_expected_move_in_version,v_reference)
  returning * into v_release;
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,after_data)
  values (p_organization_id,v_actor,'user','tenancy.reservation_released','tenancy',p_tenancy_id,p_operation_id,
    jsonb_build_object('leaseId',v_tenancy.lease_id,'releasedAt',v_release.released_at,'moveInVersion',p_expected_move_in_version));
  insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
  values (p_organization_id,'tenancy.reservation_released','tenancy',p_tenancy_id,p_operation_id,
    jsonb_build_object('tenancyId',p_tenancy_id,'leaseId',v_tenancy.lease_id,'releasedAt',v_release.released_at));
  return jsonb_build_object('tenancyId',p_tenancy_id,'releasedAt',v_release.released_at,'replayed',false);
end;
$$;
revoke all on function public.release_unstarted_tenancy_reservation(uuid,uuid,integer,uuid,text,boolean) from public,anon,service_role;
grant execute on function public.release_unstarted_tenancy_reservation(uuid,uuid,integer,uuid,text,boolean) to authenticated;

commit;
