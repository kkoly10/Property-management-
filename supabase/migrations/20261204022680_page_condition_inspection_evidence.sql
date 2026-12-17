begin;

create function public.get_condition_inspection_evidence_page(
  p_organization_id uuid,p_tenancy_id uuid,p_inspection_id uuid,p_query text,
  p_after_version_id uuid,p_selected_version_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_scope record;
  v_search text:=lower(trim(coalesce(p_query,'')));
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 or length(v_search)>80 then
    raise exception using errcode='22023',message='INVALID_INSPECTION_EVIDENCE_PAGE';
  end if;

  select i.finalized_at,t.property_id,t.unit_id into v_scope
  from private.tenancy_condition_inspections i join public.tenancies t
    on t.organization_id=i.organization_id and t.id=i.tenancy_id
  where i.organization_id=p_organization_id and i.tenancy_id=p_tenancy_id and i.id=p_inspection_id
    and (private.has_property_access(t.property_id,'lease.read') or private.has_property_access(t.property_id,'lease.manage'))
    and (private.has_property_access(t.property_id,'documents.read') or private.has_property_access(t.property_id,'documents.manage'));
  if not found then raise exception using errcode='P0002',message='INSPECTION_NOT_FOUND'; end if;

  -- This reader only supplies draft attachment choices. Keep attached and
  -- finalized evidence in the existing exact inspection reader.
  if v_scope.finalized_at is not null or not private.has_property_access(v_scope.property_id,'lease.manage')
    or not private.has_property_access(v_scope.property_id,'documents.manage') then
    return jsonb_build_object('canAttach',false,'items','[]'::jsonb,'total',0,'nextId',null,'selected',null,
      'invalidCursor',p_after_version_id is not null);
  end if;

  return (
    with eligible as materialized (
      select v.id,d.title,v.version_number,-v.version_number as version_order,v.original_filename
      from public.documents d join public.document_versions v on v.organization_id=d.organization_id and v.document_id=d.id
      where d.organization_id=p_organization_id and d.property_id=v_scope.property_id
        and d.document_type='deposit_evidence' and d.status='active'
        and (d.unit_id is null or d.unit_id=v_scope.unit_id) and (d.tenancy_id is null or d.tenancy_id=p_tenancy_id)
        and v.upload_status='clean' and v.mime_type in ('application/pdf','image/jpeg','image/png')
        and not exists(select 1 from private.tenancy_deposit_evidence b
          where b.evidence_version_id=v.id and b.tenancy_id<>p_tenancy_id)
        and not exists(select 1 from private.condition_inspection_evidence e
          where e.evidence_version_id=v.id and e.inspection_id=p_inspection_id)
    ), matching as (
      select * from eligible
      where v_search='' or strpos(lower(title),v_search)>0 or strpos(lower(original_filename),v_search)>0
    ), anchor as (
      select title,version_order,id from matching where id=p_after_version_id
    ), candidates as (
      select * from matching
      where p_after_version_id is null or (title,version_order,id)>(select title,version_order,id from anchor)
      order by title,version_order,id limit p_limit+1
    ), page as (
      select * from candidates order by title,version_order,id limit p_limit
    )
    select jsonb_build_object(
      'canAttach',true,
      'items',coalesce((select jsonb_agg(jsonb_build_object('versionId',id,'title',title,'version',version_number,
        'filename',original_filename) order by title,version_order,id) from page),'[]'::jsonb),
      'total',(select count(*) from matching),
      'nextId',case when (select count(*) from candidates)>p_limit then (
        select id from page order by title desc,version_order desc,id desc limit 1
      ) end,
      'selected',(select jsonb_build_object('versionId',id,'title',title,'version',version_number,
        'filename',original_filename) from eligible where id=p_selected_version_id),
      'invalidCursor',p_after_version_id is not null and not exists(select 1 from anchor)
    )
  );
end;
$$;
revoke all on function public.get_condition_inspection_evidence_page(uuid,uuid,uuid,text,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_condition_inspection_evidence_page(uuid,uuid,uuid,text,uuid,uuid,integer) to authenticated;

commit;
