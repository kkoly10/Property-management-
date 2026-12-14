begin;

create index operator_vendor_directory_page_idx on public.vendors(organization_id,display_name,id);

create function private.operator_managed_vendor_payload(p_vendor public.vendors,p_can_manage boolean)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'vendorId',(p_vendor).id,'displayName',(p_vendor).display_name,
    'email',(p_vendor).email,'phoneE164',(p_vendor).phone_e164,
    'status',(p_vendor).status,'createdAt',(p_vendor).created_at,
    'workOrderCount',count(*),
    'openWorkOrderCount',count(*) filter (where w.status not in ('closed','canceled')),
    'lastAssignedAt',max(w.created_at),'canManage',p_can_manage
  )
  from public.work_orders w
  where w.organization_id=(p_vendor).organization_id and w.vendor_id=(p_vendor).id;
$$;
revoke all on function private.operator_managed_vendor_payload(public.vendors,boolean)
  from public,anon,authenticated,service_role;

create function public.get_operator_vendor_management_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_can_read boolean;
  v_can_manage boolean;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('all','active','inactive','archived')
    or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_VENDOR_DIRECTORY_REQUEST';
  end if;
  v_can_manage := private.has_unscoped_org_permission(p_organization_id,'maintenance.manage');
  v_can_read := v_can_manage or private.has_unscoped_org_permission(p_organization_id,'maintenance.read');

  return (
    with scoped as not materialized (
      select v.id,v.display_name,v.status,v as vendor
      from public.vendors v
      where v.organization_id=p_organization_id and v_can_read
    ), matching as not materialized (
      select * from scoped where p_view='all' or status=p_view
    ), anchor as (
      select id,display_name from matching where id=p_after_id
    ), candidates as (
      select * from matching
      where p_after_id is null or (display_name,id)>(select display_name,id from anchor)
      order by display_name,id limit p_limit+1
    ), page as (
      select * from candidates order by display_name,id limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object(
        'all',count(*),'active',count(*) filter (where status='active'),
        'inactive',count(*) filter (where status='inactive'),'archived',count(*) filter (where status='archived')
      ) from scoped),
      'items',coalesce((select jsonb_agg(private.operator_managed_vendor_payload(p.vendor,v_can_manage)
        order by p.display_name,p.id) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>p_limit
        then (select id from page order by display_name desc,id desc limit 1) end,
      'invalidCursor',p_after_id is not null and not exists(select 1 from anchor)
    )
  );
end;
$$;
revoke all on function public.get_operator_vendor_management_page(uuid,text,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_vendor_management_page(uuid,text,uuid,integer) to authenticated;

create function public.get_operator_vendor_management_detail(p_organization_id uuid,p_vendor_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_can_manage boolean;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  v_can_manage := private.has_unscoped_org_permission(p_organization_id,'maintenance.manage');
  if not v_can_manage and not private.has_unscoped_org_permission(p_organization_id,'maintenance.read') then
    return null;
  end if;

  return (select private.operator_managed_vendor_payload(v,v_can_manage)
    from public.vendors v where v.organization_id=p_organization_id and v.id=p_vendor_id);
end;
$$;
revoke all on function public.get_operator_vendor_management_detail(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_vendor_management_detail(uuid,uuid) to authenticated;

commit;
