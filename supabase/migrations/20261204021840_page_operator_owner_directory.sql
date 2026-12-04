begin;

create index owner_entities_org_directory_order_idx
  on public.owner_entities(organization_id,display_name,id) include (status);

create function public.get_operator_owner_directory_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_after_name text;
begin
  perform private.enter_organization_context(p_organization_id);
  if not private.has_unscoped_org_permission(p_organization_id,'owner.manage') then
    return jsonb_build_object('summary',jsonb_build_object('all',0,'active',0,'history',0),'items','[]'::jsonb,'nextId',null);
  end if;
  if p_view is null or p_view not in ('all','active','history') or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_OWNER_DIRECTORY_PAGE';
  end if;
  if p_after_id is not null then
    select o.display_name into v_after_name from public.owner_entities o
    where o.organization_id=p_organization_id and o.id=p_after_id
      and (p_view='all' or (p_view='active')=(o.status='active'));
    if not found then raise exception using errcode='22023',message='INVALID_OWNER_DIRECTORY_CURSOR'; end if;
  end if;

  return (
    with matching as materialized (
      select o.id,o.display_name from public.owner_entities o
      where o.organization_id=p_organization_id and (p_view='all' or (p_view='active')=(o.status='active'))
        and (p_after_id is null or (o.display_name,o.id)>(v_after_name,p_after_id))
      order by o.display_name,o.id limit p_limit+1
    ), page as (
      select id,display_name from matching order by display_name,id limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object('all',count(*),'active',count(*) filter (where o.status='active'),
        'history',count(*) filter (where o.status<>'active')) from public.owner_entities o where o.organization_id=p_organization_id),
      'items',coalesce((select jsonb_agg(jsonb_build_object('owner_entity_id',o.id,'display_name',o.display_name,'entity_type',o.entity_type,
        'email',o.email,'phone_e164',o.phone_e164,'status',o.status,'property_count',(
          select count(distinct i.property_id)::integer from public.ownership_interests i
          where i.organization_id=p_organization_id and i.owner_entity_id=o.id
        )) order by p.display_name,p.id) from page p join public.owner_entities o on o.id=p.id and o.organization_id=p_organization_id),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit then (select p.id from page p order by p.display_name desc,p.id desc limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_operator_owner_directory_page(uuid,text,uuid,integer) from public,anon,service_role;
grant execute on function public.get_operator_owner_directory_page(uuid,text,uuid,integer) to authenticated;

commit;
