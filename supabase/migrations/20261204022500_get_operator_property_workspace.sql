begin;

create function public.get_operator_property_workspace(
  p_organization_id uuid,p_property_id uuid,p_unit_after_id uuid,
  p_tenancy_view text,p_tenancy_after_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_property public.properties%rowtype;
  v_today date;
  v_read_tenancies boolean;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_property_id is null or p_tenancy_view is null or p_tenancy_view not in ('current','scheduled','history')
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_PROPERTY_WORKSPACE_REQUEST';
  end if;

  select p.* into v_property from public.properties p
  where p.organization_id=p_organization_id and p.id=p_property_id and (
    private.has_property_access(p.id,'property.read') or private.has_property_access(p.id,'property.manage')
  );
  if not found then return null; end if;

  -- Match the existing tenancy, household, lease and move-in read boundaries.
  v_read_tenancies:=(private.has_property_access(p_property_id,'resident.read')
    or private.has_property_access(p_property_id,'resident.manage'))
    and (private.has_property_access(p_property_id,'lease.read') or private.has_property_access(p_property_id,'lease.manage'));
  v_today:=(statement_timestamp() at time zone v_property.time_zone)::date;

  return (
    with scoped_units as materialized (
      select u.id,u.unit_code,u.unit_type,u.bedrooms,u.bathrooms,u.square_feet,u.operational_status
      from public.units u where u.organization_id=p_organization_id and u.property_id=p_property_id
    ), unit_anchor as (
      select u.unit_code,u.id from scoped_units u where u.id=p_unit_after_id
    ), unit_candidates as (
      select u.* from scoped_units u
      where p_unit_after_id is null or (u.unit_code,u.id)>(select a.unit_code,a.id from unit_anchor a)
      order by u.unit_code,u.id limit p_limit+1
    ), unit_page as (
      select * from unit_candidates order by unit_code,id limit p_limit
    ), scoped_episodes as materialized (
      select t.id,t.unit_id,t.lease_id,t.household_id,t.status,t.possession_start,t.updated_at,
        coalesce(m.state,'unplanned') as handover_state,m.planned_on,m.handed_over_on,c.returned_on,
        t.status<>'closed' and m.handed_over_on is not null and c.returned_on is null as confirmed,
        t.status in ('active','notice_given','move_out_in_progress') and m.handed_over_on is null
          and c.returned_on is null as unconfirmed_hold
      from public.tenancies t
      left join private.tenancy_move_in m on m.organization_id=t.organization_id and m.tenancy_id=t.id
      left join private.tenancy_closeouts c on c.organization_id=t.organization_id and c.tenancy_id=t.id
      where v_read_tenancies and t.organization_id=p_organization_id and t.property_id=p_property_id
    ), recorded_units as (
      select e.unit_id,
        count(*) filter (where e.confirmed) as confirmed,
        count(*) filter (where e.unconfirmed_hold) as unconfirmed,
        (max(e.id::text) filter (where e.confirmed or e.unconfirmed_hold))::uuid as episode_id,
        min(e.possession_start) filter (where e.status='scheduled' and not e.confirmed) as scheduled_start
      from scoped_episodes e where e.status<>'closed' group by e.unit_id
    ), possession_by_unit as materialized (
      select r.*,case when r.confirmed+r.unconfirmed>1 then 'conflict'
        when r.confirmed=1 then 'confirmed' when r.unconfirmed=1 then 'unconfirmed' else 'none' end as state
      from recorded_units r
    ), matching as materialized (
      select e.*,
        -- Open episodes sort by start. History sorts by most recently updated.
        case when p_tenancy_view='history' then -extract(epoch from e.updated_at)
          else extract(epoch from e.possession_start::timestamp) end as page_order
      from scoped_episodes e where case p_tenancy_view
        when 'current' then e.status in ('active','notice_given','move_out_in_progress')
        when 'scheduled' then e.status='scheduled'
        else e.status='closed' end
    ), tenancy_anchor as (
      select e.page_order,e.id from matching e where e.id=p_tenancy_after_id
    ), tenancy_candidates as (
      select e.* from matching e
      where p_tenancy_after_id is null or (e.page_order,e.id)>(select a.page_order,a.id from tenancy_anchor a)
      order by e.page_order,e.id limit p_limit+1
    ), tenancy_page as (
      select * from tenancy_candidates order by page_order,id limit p_limit
    )
    select jsonb_build_object(
      'property',jsonb_build_object(
        'id',v_property.id,'organizationId',v_property.organization_id,'name',v_property.name,
        'propertyType',v_property.property_type,'countryCode',v_property.country_code,'subdivisionCode',v_property.subdivision_code,
        'locality',v_property.locality,'addressLine1',v_property.address_line1,'postalCode',v_property.postal_code,
        'timeZone',v_property.time_zone,'status',v_property.status,
        'bookName',coalesce(b.name,'Accounting book'),'currencyCode',coalesce(b.functional_currency_code::text,'—'),
        'unitCount',(select count(*) from scoped_units u where u.operational_status<>'retired')
      ),
      'units',jsonb_build_object(
        'total',(select count(*) from scoped_units),
        'items',coalesce((select jsonb_agg(jsonb_build_object(
          'id',u.id,'unitCode',u.unit_code,'unitType',u.unit_type,'bedrooms',u.bedrooms,'bathrooms',u.bathrooms,
          'squareFeet',u.square_feet,'status',u.operational_status,
          'possession',case when v_read_tenancies then jsonb_build_object(
            'state',coalesce(r.state,'none'),'householdName',h.display_name,'handedOverOn',e.handed_over_on,
            'scheduledStart',r.scheduled_start) end
        ) order by u.unit_code,u.id)
        from unit_page u left join possession_by_unit r on r.unit_id=u.id
        left join scoped_episodes e on e.id=r.episode_id and r.state in ('confirmed','unconfirmed')
        left join public.households h on h.organization_id=p_organization_id and h.id=e.household_id),'[]'::jsonb),
        'nextId',case when (select count(*) from unit_candidates)>p_limit
          then (select id from unit_page order by unit_code desc,id desc limit 1) end,
        'invalidCursor',p_unit_after_id is not null and not exists(select 1 from unit_anchor)
      ),
      'tenancies',case when v_read_tenancies then jsonb_build_object(
        'localToday',v_today,
        'counts',(select jsonb_build_object(
          'current',count(*) filter (where e.status in ('active','notice_given','move_out_in_progress')),
          'scheduled',count(*) filter (where e.status='scheduled'),'history',count(*) filter (where e.status='closed')
        ) from scoped_episodes e),
        'possessionCounts',(select jsonb_build_object(
          'confirmed',count(*) filter (where r.state='confirmed'),'unconfirmed',count(*) filter (where r.state='unconfirmed'),
          'conflicts',count(*) filter (where r.state='conflict')
        ) from scoped_units u join possession_by_unit r on r.unit_id=u.id where u.operational_status<>'retired'),
        'items',coalesce((select jsonb_agg(jsonb_build_object(
          'id',e.id,'unitCode',u.unit_code,'householdName',h.display_name,'status',e.status,
          'termStart',l.start_date,'termEnd',l.end_date,'termPosition',case when v_today<l.start_date then 'upcoming'
            when l.end_date is not null and v_today>l.end_date then 'ended' else 'current' end,
          'rentAmountMinor',l.rent_amount_minor,'currencyCode',l.currency_code,
          'possessionStart',e.possession_start,'handoverState',e.handover_state,'plannedOn',e.planned_on,
          'handedOverOn',e.handed_over_on,'returnedOn',e.returned_on,'reservationReleased',r.tenancy_id is not null
        ) order by e.page_order,e.id)
        from tenancy_page e join scoped_units u on u.id=e.unit_id
        join public.leases l on l.organization_id=p_organization_id and l.property_id=p_property_id and l.id=e.lease_id
        join public.households h on h.organization_id=p_organization_id and h.id=e.household_id
        left join private.tenancy_reservation_releases r on r.organization_id=p_organization_id and r.tenancy_id=e.id),'[]'::jsonb),
        'nextId',case when (select count(*) from tenancy_candidates)>p_limit
          then (select id from tenancy_page order by page_order desc,id desc limit 1) end,
        'invalidCursor',p_tenancy_after_id is not null and not exists(select 1 from tenancy_anchor)
      ) end
    ) from (select 1) seed
    left join public.accounting_books b on b.organization_id=p_organization_id and b.id=v_property.accounting_book_id
      and private.is_active_org_member(b.organization_id)
  );
end;
$$;

revoke all on function public.get_operator_property_workspace(uuid,uuid,uuid,text,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_property_workspace(uuid,uuid,uuid,text,uuid,integer) to authenticated;

commit;
