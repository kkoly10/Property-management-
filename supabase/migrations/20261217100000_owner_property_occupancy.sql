begin;

-- Owners asked the most basic question about their property -- how many units are rented today --
-- and the owner portal had no answer: owners cannot read units or tenancies, by design. This read
-- returns only counts per property the caller currently owns (an active owner relationship, an
-- active owner entity and an ownership interest in effect today), never a unit, tenancy, household
-- or resident row. A unit counts when it is not retired or archived; it is occupied when a tenancy
-- on it is in possession today (active, notice given or moving out, and its possession dates cover
-- today). Scheduled move-ins are not occupied yet.
create function public.get_owner_property_occupancy()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;

  return (
    with owned as materialized (
      select distinct oi.organization_id,oi.property_id
      from public.user_relationships r
      join public.ownership_interests oi
        on oi.organization_id=r.organization_id and oi.owner_entity_id=r.relationship_id
      where r.user_id=v_actor and r.relationship_type='owner_entity' and r.status='active'
        and private.is_owner_entity_for_property(oi.owner_entity_id,oi.property_id)
        and private.has_plan_entitlement(oi.organization_id,'portal.owner.standard',true)
    ), counted as materialized (
      select p.id as property_id,p.name as property_name,
        count(u.id)::integer as total_units,
        count(u.id) filter (where exists (
          select 1 from public.tenancies t
          where t.organization_id=u.organization_id and t.unit_id=u.id
            and t.status in ('active','notice_given','move_out_in_progress')
            and t.possession_start<=current_date
            and (t.possession_end is null or t.possession_end>=current_date)
        ))::integer as occupied_units
      from owned o
      join public.properties p on p.organization_id=o.organization_id and p.id=o.property_id
      left join public.units u
        on u.organization_id=p.organization_id and u.property_id=p.id
       and u.operational_status<>'retired' and u.archived_at is null
      where p.archived_at is null
      group by p.id,p.name
    )
    select jsonb_build_object('items',coalesce((select jsonb_agg(jsonb_build_object(
      'propertyId',c.property_id,'propertyName',c.property_name,'totalUnits',c.total_units,
      'occupiedUnits',c.occupied_units,'vacantUnits',c.total_units-c.occupied_units
    ) order by c.property_name,c.property_id) from counted c),'[]'::jsonb))
  );
end;
$$;

revoke all on function public.get_owner_property_occupancy() from public,anon,authenticated,service_role;
grant execute on function public.get_owner_property_occupancy() to authenticated;

commit;
