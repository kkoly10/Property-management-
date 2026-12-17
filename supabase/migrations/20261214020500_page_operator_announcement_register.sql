begin;

create index announcements_operator_register_page_idx
  on public.announcements(organization_id,updated_at desc,id asc);

create function private.operator_announcement_record(
  p_organization_id uuid,p_announcement_id uuid,p_include_body boolean
)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'announcementId',a.id,'organizationId',a.organization_id,'propertyId',a.property_id,
    'propertyName',p.name,'title',a.title,'locale',a.locale,'audienceType',a.audience_type,
    'status',a.status,'publishedAt',a.published_at,'updatedAt',a.updated_at,'version',a.version,
    'deliveryCount',(select count(*) from public.announcement_deliveries d
      where d.organization_id=a.organization_id and d.announcement_id=a.id)
  ) || case when p_include_body then jsonb_build_object('bodyText',a.body_text) else '{}'::jsonb end
  from public.announcements a
  left join public.properties p on p.organization_id=a.organization_id and p.id=a.property_id
  where a.organization_id=p_organization_id and a.id=p_announcement_id;
$$;
revoke all on function private.operator_announcement_record(uuid,uuid,boolean)
  from public,anon,authenticated,service_role;

create function public.get_operator_announcement_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_after_updated_at timestamptz,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('all','pending','history')
    or p_limit is null or p_limit not between 1 and 50
    or (p_after_id is null)<>(p_after_updated_at is null) then
    raise exception using errcode='22023',message='INVALID_ANNOUNCEMENT_PAGE';
  end if;

  return (
    with scoped as not materialized (
      select a.id,a.updated_at,a.status in ('draft','scheduled','publishing') as pending
      from public.announcements a
      where a.organization_id=p_organization_id and private.can_manage_announcement(a.id)
    ), matching as not materialized (
      select * from scoped where p_view='all' or (p_view='pending')=pending
    ), anchor as (
      select id from matching where id=p_after_id and updated_at=p_after_updated_at
    ), candidates as (
      select id,updated_at from matching
      where p_after_id is null or (
        exists(select 1 from anchor)
        and updated_at<=p_after_updated_at and (updated_at<p_after_updated_at or id>p_after_id)
      )
      order by updated_at desc,id asc limit p_limit+1
    ), page as (
      select id,updated_at from candidates order by updated_at desc,id asc limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object(
        'all',count(*),'pending',count(*) filter (where pending),'history',count(*) filter (where not pending)
      ) from scoped),
      'items',coalesce((select jsonb_agg(private.operator_announcement_record(p_organization_id,page.id,false)
        order by page.updated_at desc,page.id asc) from page),'[]'::jsonb),
      'nextCursor',case when (select count(*) from candidates)>p_limit then (
        select jsonb_build_object('announcementId',id,'updatedAt',updated_at)
        from page order by updated_at asc,id desc limit 1
      ) end,
      'invalidCursor',p_after_id is not null and not exists(select 1 from anchor)
    )
  );
end;
$$;
revoke all on function public.get_operator_announcement_page(uuid,text,uuid,timestamptz,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_announcement_page(uuid,text,uuid,timestamptz,integer) to authenticated;

create function public.get_operator_announcement_detail(p_organization_id uuid,p_announcement_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if not private.can_manage_announcement(p_announcement_id) then
    return null;
  end if;
  return private.operator_announcement_record(p_organization_id,p_announcement_id,true);
end;
$$;
revoke all on function public.get_operator_announcement_detail(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_announcement_detail(uuid,uuid) to authenticated;

-- Authoring options have independent authority and never load the announcement register or delivery rows.
create function public.get_operator_announcement_composer_options(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  return (
    with properties as materialized (
      select p.organization_id,p.id,p.name from public.properties p
      where p.organization_id=p_organization_id and private.has_property_access(p.id,'resident.manage')
    )
    select jsonb_build_object(
      'properties',coalesce((select jsonb_agg(jsonb_build_object(
        'organizationId',p.organization_id,'propertyId',p.id,'propertyName',p.name
      ) order by p.name,p.id) from properties p),'[]'::jsonb),
      'tenancies',coalesce((select jsonb_agg(jsonb_build_object(
        'organizationId',t.organization_id,'propertyId',t.property_id,'propertyName',p.name,
        'tenancyId',t.id,'unitCode',u.unit_code,'householdName',h.display_name
      ) order by p.name,u.unit_code,t.id)
      from properties p
      join public.tenancies t on t.organization_id=p.organization_id and t.property_id=p.id
      join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id
      join public.households h on h.organization_id=t.organization_id and h.id=t.household_id
      where t.status in ('scheduled','active','notice_given','move_out_in_progress')),'[]'::jsonb)
    )
  );
end;
$$;
revoke all on function public.get_operator_announcement_composer_options(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_announcement_composer_options(uuid) to authenticated;

commit;
