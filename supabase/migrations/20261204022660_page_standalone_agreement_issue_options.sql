begin;

create function private.enter_standalone_agreement_options_context(
  p_organization_id uuid,p_kind text,p_property_id uuid,p_unit_id uuid,p_query text,p_limit integer
)
returns void language plpgsql security definer set search_path='' as $$
declare
  v_actor_id uuid:=auth.uid();
  v_now timestamptz:=clock_timestamp();
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_kind is null or p_kind not in ('properties','units','documents')
    or length(trim(coalesce(p_query,'')))>100
    or p_limit is null or p_limit not between 1 and 50
    or (p_kind='properties' and (p_property_id is not null or p_unit_id is not null))
    or (p_kind='units' and (p_property_id is null or p_unit_id is not null))
    or (p_kind='documents' and (p_property_id is null or p_unit_id is null)) then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_ISSUE_OPTIONS_REQUEST';
  end if;

  -- Require the same actor authority as issue_rental_agreement. Check ownership
  -- before MFA so operators who cannot issue do not get an enrollment prompt.
  if not private.is_agreement_actor_verified(v_actor_id) or not exists (
    select 1 from public.organization_memberships m
    where m.organization_id=p_organization_id and m.user_id=v_actor_id and m.role_code='org_owner'
      and m.status='active' and m.starts_at<=v_now and (m.ends_at is null or m.ends_at>v_now)
  ) then
    raise exception using errcode='42501',message='AGREEMENT_ISSUE_FORBIDDEN';
  end if;
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then
    raise exception using errcode='42501',message='MFA_REQUIRED';
  end if;
end;
$$;
revoke all on function private.enter_standalone_agreement_options_context(uuid,text,uuid,uuid,text,integer)
  from public,anon,authenticated,service_role;
grant execute on function private.enter_standalone_agreement_options_context(uuid,text,uuid,uuid,text,integer)
  to authenticated;

create function public.get_standalone_agreement_issue_options_page(
  p_organization_id uuid,p_kind text,p_property_id uuid,p_unit_id uuid,p_query text,p_after_id uuid,p_selected_id uuid,p_limit integer
)
returns jsonb language sql security invoker set search_path=''
begin atomic
  select private.enter_standalone_agreement_options_context(p_organization_id,p_kind,p_property_id,p_unit_id,p_query,p_limit);

  with properties_in_scope as materialized (
    select p.id,p.name from public.properties p
    where p.organization_id=p_organization_id and p.status<>'archived'
      and (p_kind='properties' or p.id=p_property_id)
      -- The context has already established the membership required by
      -- can_manage_rental_agreement. Keep its property predicates under RLS.
      and private.has_property_access(p.id,'documents.manage') and private.has_property_access(p.id,'lease.manage')
  ), units_in_scope as materialized (
    select u.id,u.property_id,u.unit_code,p.name as property_name
    from properties_in_scope p join public.units u on u.property_id=p.id and u.organization_id=p_organization_id
    where p_kind in ('units','documents') and u.operational_status='active'
      and (p_kind='units' or u.id=p_unit_id)
  ), options as materialized (
    select p.id,lower(p.name) as sort_name,null::text as search_filename,
      jsonb_build_object('id',p.id,'name',p.name) as item
    from properties_in_scope p where p_kind='properties'
    union all
    select u.id,lower(u.unit_code),null::text,jsonb_build_object(
      'id',u.id,'code',u.unit_code,'propertyId',u.property_id,'property',u.property_name
    )
    from units_in_scope u where p_kind='units'
    union all
    select v.id,lower(d.title),lower(v.original_filename),jsonb_build_object(
      'id',v.id,'documentId',d.id,'propertyId',d.property_id,'unitId',d.unit_id,
      'title',d.title,'version',v.version_number,'filename',v.original_filename
    )
    from units_in_scope u join public.documents d
      on d.organization_id=p_organization_id and d.property_id=u.property_id and (d.unit_id is null or d.unit_id=u.id)
    join lateral (
      select dv.id,dv.version_number,dv.original_filename,dv.upload_status,dv.storage_bucket,dv.mime_type
      from public.document_versions dv where dv.organization_id=d.organization_id and dv.document_id=d.id
      order by dv.version_number desc limit 1
    ) v on true
    -- Keep the existing picker rule: an older clean version cannot substitute
    -- for a newer version whose scan or format makes it unavailable.
    where p_kind='documents' and d.document_type='rental_agreement_source' and d.status='active' and d.tenancy_id is null
      and v.upload_status='clean' and v.storage_bucket='private-documents' and v.mime_type='application/pdf'
  ), search as (
    select lower(trim(coalesce(p_query,''))) as term
  ), matching as (
    select o.* from options o cross join search s
    where s.term='' or strpos(o.sort_name,s.term)>0 or strpos(o.search_filename,s.term)>0
  ), anchor as (
    select id,sort_name from matching where id=p_after_id
  ), candidates as (
    select * from matching
    where p_after_id is null or (sort_name,id)>(select sort_name,id from anchor)
    order by sort_name,id limit p_limit+1
  ), page as (
    select * from candidates order by sort_name,id limit p_limit
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(item order by sort_name,id) from page),'[]'::jsonb),
    'total',(select count(*) from matching),
    'nextId',case when (select count(*) from candidates)>p_limit then (
      select id from page order by sort_name desc,id desc limit 1
    ) end,
    'selected',(select item from options where id=p_selected_id),
    'invalidCursor',p_after_id is not null and not exists(select 1 from anchor),
    'scopeUnavailable',case p_kind
      when 'units' then not exists(select 1 from properties_in_scope)
      when 'documents' then not exists(select 1 from units_in_scope)
      else false
    end
  );
end;
revoke all on function public.get_standalone_agreement_issue_options_page(uuid,text,uuid,uuid,text,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_standalone_agreement_issue_options_page(uuid,text,uuid,uuid,text,uuid,uuid,integer)
  to authenticated;

commit;
