begin;

create function private.enter_resident_directory_context(
  p_organization_id uuid,p_view text,p_after_person_id uuid,p_after_tenancy_id uuid,p_tenancy_id uuid,p_limit integer
)
returns void language plpgsql security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('all','current','scheduled')
    or p_limit is null or p_limit not between 1 and 50
    or (p_after_person_id is null)<>(p_after_tenancy_id is null)
    or (p_tenancy_id is not null and p_after_person_id is not null) then
    raise exception using errcode='22023',message='INVALID_RESIDENT_DIRECTORY_REQUEST';
  end if;
end;
$$;
revoke all on function private.enter_resident_directory_context(uuid,text,uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function private.enter_resident_directory_context(uuid,text,uuid,uuid,uuid,integer) to authenticated;

create function public.get_operator_resident_directory_page(
  p_organization_id uuid,p_view text,p_after_person_id uuid,p_after_tenancy_id uuid,p_tenancy_id uuid,p_limit integer
)
returns jsonb language sql security invoker set search_path=''
begin atomic
  select private.enter_resident_directory_context(
    p_organization_id,p_view,p_after_person_id,p_after_tenancy_id,p_tenancy_id,p_limit
  );

  with live_tenancies as materialized (
    select t.id,t.property_id,t.unit_id,t.household_id,t.lease_id,t.status
    from public.tenancies t
    where t.organization_id=p_organization_id and t.status in ('scheduled','active','notice_given','move_out_in_progress')
      and (p_tenancy_id is null or t.id=p_tenancy_id)
  ), properties_in_scope as materialized (
    select t.property_id from (select distinct property_id from live_tenancies) t
    where (private.has_property_access(t.property_id,'resident.read') or private.has_property_access(t.property_id,'resident.manage'))
      and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'))
  ), scoped as materialized (
    select distinct p.id as person_id,t.id as tenancy_id,t.status,lower(concat_ws(' ',p.first_name,p.last_name)) as sort_name,
      concat_ws(' ',p.first_name,p.last_name) as name,p.email,p.phone_e164,h.display_name as household_name,
      coalesce(pr.name,'Property') as property_name,coalesce(u.unit_code,'—') as unit_code,
      l.start_date,l.end_date,l.rent_amount_minor,l.currency_code
    from live_tenancies t
    join properties_in_scope s on s.property_id=t.property_id
    join public.households h on h.organization_id=p_organization_id and h.id=t.household_id
    join public.household_members m on m.organization_id=h.organization_id and m.household_id=h.id and m.ends_on is null
    join public.people p on p.organization_id=m.organization_id and p.id=m.person_id and p.archived_at is null
    join public.leases l on l.organization_id=h.organization_id and l.id=t.lease_id
      and l.property_id=t.property_id and l.unit_id=t.unit_id and l.household_id=t.household_id
    left join public.properties pr on pr.organization_id=h.organization_id and pr.id=t.property_id
    left join public.units u on u.organization_id=h.organization_id and u.property_id=t.property_id and u.id=t.unit_id
  ), matching as (
    select * from scoped s where p_view='all' or (s.status='scheduled')=(p_view='scheduled')
  ), anchor as (
    select sort_name,person_id,tenancy_id from matching where person_id=p_after_person_id and tenancy_id=p_after_tenancy_id
  ), candidates as (
    select * from matching
    where p_after_person_id is null or (sort_name,person_id,tenancy_id)>(select sort_name,person_id,tenancy_id from anchor)
    order by sort_name,person_id,tenancy_id limit p_limit+1
  ), page as (
    select * from candidates order by sort_name,person_id,tenancy_id limit p_limit
  )
  select jsonb_build_object(
    'summary',(select jsonb_build_object('all',count(*),'current',count(*) filter (where status<>'scheduled'),
      'scheduled',count(*) filter (where status='scheduled')) from scoped),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'personId',p.person_id,'tenancyId',p.tenancy_id,'organizationId',p_organization_id,'name',p.name,'email',p.email,
      'phoneE164',p.phone_e164,'householdName',p.household_name,'propertyName',p.property_name,'unitCode',p.unit_code,
      'tenancyStatus',p.status,'leaseStart',p.start_date,'leaseEnd',p.end_date,'rentAmountMinor',p.rent_amount_minor,
      'currencyCode',p.currency_code,'invitationState',coalesce(r.status,'not_invited')
    ) order by p.sort_name,p.person_id,p.tenancy_id)
    from page p left join lateral (
      select r.status from public.user_relationships r where r.organization_id=p_organization_id
        and r.relationship_id=p.person_id and r.relationship_type='resident_person' and r.status in ('active','invited')
      order by (r.status='active') desc,r.id limit 1
    ) r on true),'[]'::jsonb),
    'next',case when (select count(*) from candidates)>p_limit then (
      select jsonb_build_object('personId',person_id,'tenancyId',tenancy_id) from page
      order by sort_name desc,person_id desc,tenancy_id desc limit 1
    ) end,
    'invalidCursor',p_after_person_id is not null and not exists(select 1 from anchor)
  );
end;
revoke all on function public.get_operator_resident_directory_page(uuid,text,uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_resident_directory_page(uuid,text,uuid,uuid,uuid,integer) to authenticated;

commit;
