begin;

alter table private.authority_write_locks
  drop constraint authority_write_locks_scope_check,
  add check (scope in ('staff','property_ownership','signed_document','self_managing_home_inventory'));

-- An exact home can use its declared room inventory or an entire-home unit.
-- An archived or retired sibling still counts while its recorded obligation is live.
create function private.self_managing_home_has_opposite_unit(
  p_organization_id uuid, p_property_id uuid, p_unit_id uuid, p_unit_type text
) returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.organizations o join public.units sibling on sibling.organization_id=o.id
    where o.id=p_organization_id and o.customer_path='self_managing'
      and sibling.property_id=p_property_id and sibling.id<>p_unit_id
      and sibling.unit_type=case p_unit_type when 'room' then 'entire_home' when 'entire_home' then 'room' end
      and ((sibling.archived_at is null and sibling.operational_status<>'retired')
        or exists (
          select 1 from public.tenancies t where t.organization_id=o.id and t.property_id=p_property_id
            and t.unit_id=sibling.id and t.status in ('scheduled','active','notice_given','move_out_in_progress')
        ))
  );
$$;
revoke all on function private.self_managing_home_has_opposite_unit(uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;

create function private.self_managing_home_inventory_blocked(
  p_organization_id uuid, p_property_id uuid, p_unit_id uuid
) returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.units u
    where u.organization_id=p_organization_id and u.property_id=p_property_id and u.id=p_unit_id
      and u.unit_type in ('room','entire_home')
      and private.self_managing_home_has_opposite_unit(u.organization_id,u.property_id,u.id,u.unit_type)
  );
$$;
revoke all on function private.self_managing_home_inventory_blocked(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

create function private.guard_self_managing_home_unit()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.unit_type is null or new.unit_type not in ('room','entire_home')
    or new.archived_at is not null or new.operational_status='retired'
    or not exists (
      select 1 from public.organizations o where o.id=new.organization_id and o.customer_path='self_managing'
    ) then return new; end if;
  if tg_op='UPDATE' and (old.organization_id,old.property_id,old.unit_type)
    is not distinct from (new.organization_id,new.property_id,new.unit_type)
    and old.archived_at is null and old.operational_status<>'retired' then
    return new;
  end if;

  perform private.lock_authority_write('self_managing_home_inventory',new.property_id);
  if private.self_managing_home_has_opposite_unit(new.organization_id,new.property_id,new.id,new.unit_type) then
    raise exception using errcode='23514',message='MIXED_HOME_INVENTORY_UNSUPPORTED';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_self_managing_home_unit() from public,anon,authenticated,service_role;

create trigger guard_self_managing_home_unit
  before insert or update of organization_id,property_id,unit_type,operational_status,archived_at on public.units
  for each row execute function private.guard_self_managing_home_unit();

create function private.require_supported_home_inventory(p_organization_id uuid,p_property_id uuid,p_unit_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not exists (
    select 1 from public.units u join public.organizations o on o.id=u.organization_id
    where u.organization_id=p_organization_id and u.property_id=p_property_id and u.id=p_unit_id
      and u.unit_type in ('room','entire_home') and o.customer_path='self_managing'
  ) then return; end if;
  perform private.lock_authority_write('self_managing_home_inventory',p_property_id);
  if private.self_managing_home_inventory_blocked(p_organization_id,p_property_id,p_unit_id) then
    raise exception using errcode='23514',message='MIXED_HOME_INVENTORY_UNSUPPORTED';
  end if;
end;
$$;
revoke all on function private.require_supported_home_inventory(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

create function public.get_rental_inventory_blocker(p_organization_id uuid,p_unit_id uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare v_property_id uuid;
begin
  perform private.enter_organization_context(p_organization_id);
  select u.property_id into v_property_id from public.units u where u.organization_id=p_organization_id and u.id=p_unit_id
    and (private.has_property_access(u.property_id,'property.read') or private.has_property_access(u.property_id,'property.manage')
      or private.has_property_access(u.property_id,'lease.manage'));
  if not found then raise exception using errcode='P0002',message='UNIT_NOT_FOUND'; end if;
  return private.self_managing_home_inventory_blocked(p_organization_id,v_property_id,p_unit_id);
end;
$$;
revoke all on function public.get_rental_inventory_blocker(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_rental_inventory_blocker(uuid,uuid) to authenticated;

create or replace function private.fence_workspace_listing_publication()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not private.lock_workspace_open_for_new_work(new.organization_id) then
    raise exception using errcode='23514',message='RENTAL_LISTING_PUBLIC_UNAVAILABLE';
  end if;
  perform private.require_supported_home_inventory(new.organization_id,new.property_id,new.unit_id);
  return new;
end;
$$;

create or replace function private.fence_workspace_prospect_admission()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not private.lock_workspace_open_for_new_work(new.organization_id)
    or private.self_managing_home_inventory_blocked(new.organization_id,new.property_id,new.unit_id) then
    raise exception using errcode='P0002',message='LISTING_NOT_AVAILABLE';
  end if;
  return new;
end;
$$;

create function private.guard_self_managing_home_claim()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform private.require_supported_home_inventory(new.organization_id,new.property_id,new.unit_id);
  return new;
end;
$$;
revoke all on function private.guard_self_managing_home_claim() from public,anon,authenticated,service_role;

create trigger guard_self_managing_home_tour_schedule
  before update of status,confirmed_start_at,confirmed_end_at,renter_change_pending,renter_preferences_updated_at
  on public.rental_tour_requests for each row when (
    new.cancelled_at is null and (
      (new.status='confirmed' and (old.status is distinct from new.status
        or old.confirmed_start_at is distinct from new.confirmed_start_at
        or old.confirmed_end_at is distinct from new.confirmed_end_at))
      or (new.renter_change_pending and (
        old.renter_change_pending is distinct from new.renter_change_pending
        or old.renter_preferences_updated_at is distinct from new.renter_preferences_updated_at
      ))
    )
  ) execute function private.guard_self_managing_home_claim();

create trigger guard_self_managing_home_agreement_issue
  before insert on private.rental_agreements for each row when (new.status='open')
  execute function private.guard_self_managing_home_claim();

create trigger guard_self_managing_home_tenancy_insert
  before insert on public.tenancies for each row when (new.status in ('scheduled','active','notice_given','move_out_in_progress'))
  execute function private.guard_self_managing_home_claim();

create trigger guard_self_managing_home_tenancy_growth
  before update of organization_id,property_id,unit_id,status,possession_start,possession_end on public.tenancies for each row when (
    new.status in ('scheduled','active','notice_given','move_out_in_progress')
    and ((old.organization_id,old.property_id,old.unit_id) is distinct from (new.organization_id,new.property_id,new.unit_id)
      or old.status not in ('scheduled','active','notice_given','move_out_in_progress')
      or (old.status='scheduled' and new.status<>'scheduled')
      or new.possession_start<old.possession_start
      or (old.possession_end is not null and (new.possession_end is null or new.possession_end>old.possession_end)))
  ) execute function private.guard_self_managing_home_claim();

create function private.guard_self_managing_home_handover()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_tenancy public.tenancies%rowtype;
begin
  select * into strict v_tenancy from public.tenancies t where t.organization_id=new.organization_id and t.id=new.tenancy_id;
  perform private.require_supported_home_inventory(v_tenancy.organization_id,v_tenancy.property_id,v_tenancy.unit_id);
  return new;
end;
$$;
revoke all on function private.guard_self_managing_home_handover() from public,anon,authenticated,service_role;

create trigger guard_self_managing_home_handover
  before insert on private.tenancy_move_in for each row when (new.state='handed_over')
  execute function private.guard_self_managing_home_handover();

create trigger guard_self_managing_home_handover_transition
  before update of state on private.tenancy_move_in for each row
  when (new.state='handed_over' and old.state is distinct from new.state)
  execute function private.guard_self_managing_home_handover();

-- Keep the existing worker, receipt, and listing contracts. In particular the
-- worker filters ineligible rows before LIMIT and rechecks before the UPDATE.
do $migration$
declare
  v_definition text;
  v_anchor text;
  v_signature regprocedure;
begin
  foreach v_signature in array array[
    'public.set_rental_listing_status(uuid,uuid,integer,text,text)'::regprocedure,
    'public.set_rental_listing_visibility(uuid,uuid,integer,text,text)'::regprocedure
  ] loop
    v_definition:=pg_get_functiondef(v_signature);
    v_anchor:='    if not private.rental_listing_date_available(v_listing.organization_id,v_listing.property_id,v_listing.unit_id,v_listing.available_on) then';
    if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
      raise exception 'Mixed inventory guard could not identify listing availability in %',v_signature;
    end if;
    execute replace(v_definition,v_anchor,
      $source$    if private.self_managing_home_inventory_blocked(v_listing.organization_id,v_listing.property_id,v_listing.unit_id) then
      raise exception using errcode='23514',message='MIXED_HOME_INVENTORY_UNSUPPORTED';
    end if;
$source$||v_anchor);
  end loop;

  -- Public photos read the same direct listing projection. Keep the existing
  -- date predicate unchanged for audit-preserving cancellation and handback.
  foreach v_signature in array array[
    'public.get_public_rental_listing(uuid)'::regprocedure,
    'public.search_public_rental_listings(text,text,text,bigint,bigint,numeric,text,date,timestamptz,uuid,integer)'::regprocedure
  ] loop
    v_definition:=pg_get_functiondef(v_signature);
    v_anchor:='and private.rental_listing_date_available(l.organization_id,l.property_id,l.unit_id,l.available_on)';
    if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
      raise exception 'Mixed inventory guard could not identify public listing availability in %',v_signature;
    end if;
    execute replace(v_definition,v_anchor,
      v_anchor||E'\n    and not private.self_managing_home_inventory_blocked(l.organization_id,l.property_id,l.unit_id)');
  end loop;

  v_definition:=pg_get_functiondef('public.start_due_homeowner_tenancies(timestamptz,integer)'::regprocedure);
  v_anchor:='      and not private.unit_handback_blocks_start(t.organization_id,t.unit_id,(p_at at time zone tz.name)::date)';
  if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
    raise exception 'Mixed inventory guard could not identify the scheduled start candidates';
  end if;
  v_definition:=replace(v_definition,v_anchor,
    E'      and not private.self_managing_home_inventory_blocked(t.organization_id,t.property_id,t.unit_id)\n'||v_anchor);
  v_anchor:='        and not private.unit_handback_blocks_start(t.organization_id,t.unit_id,(p_at at time zone v_candidate.time_zone)::date)';
  if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
    raise exception 'Mixed inventory guard could not identify the scheduled start update';
  end if;
  execute replace(v_definition,v_anchor,
    E'        and not private.self_managing_home_inventory_blocked(t.organization_id,t.property_id,t.unit_id)\n'||v_anchor);

  v_definition:=pg_get_functiondef('public.get_tenancy_move_in(uuid,uuid)'::regprocedure);
  v_anchor:=$source$    'version',coalesce(v_state.version,0),'state',coalesce(v_state.state,'unplanned'),'plannedOn',v_state.planned_on,$source$;
  if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
    raise exception 'Mixed inventory guard could not identify the existing move-in projection';
  end if;
  execute replace(v_definition,v_anchor,
    $source$    'inventoryBlocked',private.self_managing_home_inventory_blocked(v_tenancy.organization_id,v_tenancy.property_id,v_tenancy.unit_id),$source$||E'\n'||v_anchor);
end;
$migration$;

commit;
