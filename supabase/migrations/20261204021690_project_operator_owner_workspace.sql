begin;

-- Operator directory and owner detail use the same scoped projection. The
-- raw owner and interest tables retain their existing grants.
create function public.get_operator_owner_directory(p_organization_id uuid,p_owner_id uuid default null)
returns table(owner_entity_id uuid,display_name text,entity_type text,email text,phone_e164 text,status text,property_count integer)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if not private.has_unscoped_org_permission(p_organization_id,'owner.manage') then
    return;
  end if;
  return query select o.id,o.display_name,o.entity_type,o.email::text,o.phone_e164,o.status,
    (select count(distinct i.property_id)::integer from public.ownership_interests i
      where i.organization_id=o.organization_id and i.owner_entity_id=o.id)
  from public.owner_entities o where o.organization_id=p_organization_id and (p_owner_id is null or o.id=p_owner_id)
  order by o.display_name,o.id;
end;
$$;
revoke all on function public.get_operator_owner_directory(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_operator_owner_directory(uuid,uuid) to authenticated;

create function public.get_operator_owner_interests(p_organization_id uuid,p_owner_id uuid)
returns table(ownership_interest_id uuid,property_id uuid,property_name text,ownership_fraction numeric,effective_from date,effective_to date)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if not private.has_unscoped_org_permission(p_organization_id,'owner.manage') then
    return;
  end if;
  return query select i.id,i.property_id,p.name,i.ownership_fraction,i.effective_from,i.effective_to
  from public.ownership_interests i join public.properties p on p.organization_id=i.organization_id and p.id=i.property_id
  where i.organization_id=p_organization_id and i.owner_entity_id=p_owner_id
  order by i.effective_from desc,i.id;
end;
$$;
revoke all on function public.get_operator_owner_interests(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_operator_owner_interests(uuid,uuid) to authenticated;

-- Document delivery choices have a distinct minimum projection. A shared
-- workspace contact list does not make unrelated owners deliverable.
create function public.get_operator_owner_document_recipients(p_organization_id uuid)
returns table(id uuid,display_name text,has_email boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if not private.has_unscoped_org_permission(p_organization_id,'owner.manage') then
    return;
  end if;
  return query select o.id,o.display_name,o.email is not null from public.owner_entities o
  where o.organization_id=p_organization_id and exists (
    select 1 from public.user_relationships r where r.organization_id=o.organization_id and r.relationship_id=o.id
      and r.relationship_type='owner_entity' and r.status='active'
  ) order by o.display_name,o.id;
end;
$$;
revoke all on function public.get_operator_owner_document_recipients(uuid) from public,anon,service_role;
grant execute on function public.get_operator_owner_document_recipients(uuid) to authenticated;

commit;
