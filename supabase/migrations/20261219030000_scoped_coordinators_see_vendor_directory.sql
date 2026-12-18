begin;

-- A maintenance coordinator limited to some properties saw an empty vendor list, so they could only
-- ever open in-house work orders: every vendor read checked for a workspace-wide membership, and a
-- property-scoped one never has that. Assigning a vendor was already allowed for them (the work order
-- command checks the property and that the vendor is an active vendor of this organization), so the
-- empty list was the only thing in the way.
--
-- After this migration, anyone who manages maintenance at ANY of the organization's properties can
-- read the organization's vendor directory: the active list used to assign work, the directory page,
-- and a vendor's detail. Adding, editing, deactivating and archiving vendors still need workspace-wide
-- maintenance.manage (`create_vendor` and `update_vendor` are unchanged): a vendor added or archived
-- by one building's coordinator would change what every other building can assign.
--
-- Read-only and technician roles at a property gain nothing here; they still see a vendor only through
-- a work order at their property (the `vendors_operator_or_self_read` policy, unchanged).
--
-- A reader limited to some properties sees each vendor's work-order counts for THEIR properties only,
-- so the directory does not reveal how much work other buildings send a vendor.

-- True when the caller holds the permission workspace-wide, or at one or more of the organization's
-- properties. The scoped branch reuses `has_property_access` on the caller's own scope rows, so the
-- membership status, dates, role and active-organization rules are the same ones every property
-- gate uses.
create function private.has_property_permission_in_org(target_organization uuid,target_permission text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select private.has_unscoped_org_permission(target_organization,target_permission)
    or exists(
      select 1
      from public.organization_memberships m
      join public.membership_property_scopes s on s.membership_id=m.id
      where m.organization_id=target_organization
        and m.user_id=(select auth.uid())
        and private.has_property_access(s.property_id,target_permission)
    )
$$;
revoke all on function private.has_property_permission_in_org(uuid,text) from public,anon,authenticated,service_role;

-- Same card as `operator_managed_vendor_payload`, with the work-order counts limited to the
-- properties the reader can see unless they read the whole workspace.
create function private.operator_vendor_payload_for_reader(p_vendor public.vendors,p_can_manage boolean,p_all_properties boolean)
returns jsonb language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'vendorId',(p_vendor).id,'displayName',(p_vendor).display_name,
    'email',(p_vendor).email,'phoneE164',(p_vendor).phone_e164,
    'status',(p_vendor).status,'createdAt',(p_vendor).created_at,
    'workOrderCount',count(*),
    'openWorkOrderCount',count(*) filter (where w.status not in ('closed','canceled')),
    'lastAssignedAt',max(w.created_at),'canManage',p_can_manage
  )
  from public.work_orders w
  where w.organization_id=(p_vendor).organization_id and w.vendor_id=(p_vendor).id
    and (p_all_properties
      or private.has_property_access(w.property_id,'maintenance.read')
      or private.has_property_access(w.property_id,'maintenance.manage'));
$$;
revoke all on function private.operator_vendor_payload_for_reader(public.vendors,boolean,boolean)
  from public,anon,authenticated,service_role;

-- The active list the work-order form assigns from. Unchanged but for the scoped branch. Reached only
-- through `get_operator_vendor_directory(uuid)`, which sets the organization context first; the bare
-- form stays revoked from browser roles.
create or replace function public.get_operator_vendor_directory()
returns jsonb
language sql stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'vendorId',v.id,'displayName',v.display_name,'email',v.email,'phoneE164',v.phone_e164,'status',v.status
  ) order by v.display_name),'[]'::jsonb)
  from public.vendors v
  where v.status='active'
    and (private.active_organization_id() is null or v.organization_id=private.active_organization_id())
    and (private.has_unscoped_org_permission(v.organization_id,'maintenance.read')
      or private.has_property_permission_in_org(v.organization_id,'maintenance.manage'))
$$;
revoke all on function public.get_operator_vendor_directory() from public,anon,authenticated;

-- The directory page. Adds `canManage` at the top level so the page can tell a reader who may add a
-- vendor from one who may not even when the directory is empty.
create or replace function public.get_operator_vendor_management_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_can_read boolean;
  v_can_manage boolean;
  v_all_properties boolean;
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
  v_all_properties := v_can_manage or private.has_unscoped_org_permission(p_organization_id,'maintenance.read');
  v_can_read := v_all_properties or private.has_property_permission_in_org(p_organization_id,'maintenance.manage');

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
      'items',coalesce((select jsonb_agg(private.operator_vendor_payload_for_reader(p.vendor,v_can_manage,v_all_properties)
        order by p.display_name,p.id) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>p_limit
        then (select id from page order by display_name desc,id desc limit 1) end,
      'invalidCursor',p_after_id is not null and not exists(select 1 from anchor),
      'canManage',v_can_manage
    )
  );
end;
$$;
revoke all on function public.get_operator_vendor_management_page(uuid,text,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_vendor_management_page(uuid,text,uuid,integer) to authenticated;

create or replace function public.get_operator_vendor_management_detail(p_organization_id uuid,p_vendor_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_can_manage boolean;
  v_all_properties boolean;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  v_can_manage := private.has_unscoped_org_permission(p_organization_id,'maintenance.manage');
  v_all_properties := v_can_manage or private.has_unscoped_org_permission(p_organization_id,'maintenance.read');
  if not v_all_properties and not private.has_property_permission_in_org(p_organization_id,'maintenance.manage') then
    return null;
  end if;

  return (select private.operator_vendor_payload_for_reader(v,v_can_manage,v_all_properties)
    from public.vendors v where v.organization_id=p_organization_id and v.id=p_vendor_id);
end;
$$;
revoke all on function public.get_operator_vendor_management_detail(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_vendor_management_detail(uuid,uuid) to authenticated;

commit;
