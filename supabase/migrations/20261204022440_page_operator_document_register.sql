begin;

create index operator_document_register_page_idx on public.documents(organization_id,created_at desc,id desc)
  where document_type<>'rental_listing_photo';

create function public.get_operator_document_register_page(
  p_organization_id uuid,p_view text,p_after_id uuid,p_document_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  if p_view is null or p_view not in ('all','clean','pending','rejected')
    or p_limit is null or p_limit not between 1 and 50
    or (p_after_id is not null and p_document_id is not null) then
    raise exception using errcode='22023',message='INVALID_DOCUMENT_REGISTER_REQUEST';
  end if;

  return (
    with scoped as materialized (
      select d.id,d.title,d.document_type,d.property_id,d.source,d.status,d.created_at,
        v.id as version_id,v.version_number,v.original_filename,v.mime_type,v.size_bytes,v.upload_status,
        case when d.property_id is null then private.has_unscoped_org_permission(d.organization_id,'documents.manage')
          else private.has_property_access(d.property_id,'documents.manage') end as can_manage
      from public.documents d
      join lateral (
        select latest.id,latest.version_number,latest.original_filename,latest.mime_type,latest.size_bytes,latest.upload_status
        from public.document_versions latest where latest.organization_id=d.organization_id and latest.document_id=d.id
        order by latest.version_number desc limit 1
      ) v on true
      where d.organization_id=p_organization_id and d.document_type<>'rental_listing_photo'
        and case when d.property_id is null then (
          private.has_unscoped_org_permission(d.organization_id,'documents.read')
          or private.has_unscoped_org_permission(d.organization_id,'documents.manage')) else (
          private.has_property_access(d.property_id,'documents.read')
          or private.has_property_access(d.property_id,'documents.manage')) end
        and private.can_read_document_version(v.id)
    ), matching as (
      select * from scoped where p_view='all' or upload_status=p_view
        or (p_view='pending' and upload_status in ('quarantined','scanning'))
    ), anchor as (
      select id,created_at from matching where id=p_after_id
    ), page_candidates as (
      select * from matching
      where (p_document_id is null or id=p_document_id)
        and (p_after_id is null or (created_at,id)<(select created_at,id from anchor))
      order by created_at desc,id desc limit p_limit+1
    ), page as (
      select * from page_candidates order by created_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'summary',(select jsonb_build_object('stored',count(*),'clean',count(*) filter (where upload_status='clean'),
          'pending',count(*) filter (where upload_status in ('quarantined','scanning')),
          'rejected',count(*) filter (where upload_status='rejected')) from scoped),
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'id',id,'title',title,'documentType',document_type,'propertyId',property_id,'source',source,'status',status,
        'createdAt',created_at,'versionId',version_id,'versionNumber',version_number,'originalFilename',original_filename,
        'mimeType',mime_type,'sizeBytes',size_bytes,'uploadStatus',upload_status,'canManage',can_manage
      ) order by created_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from page_candidates)>p_limit
        then (select id from page order by created_at,id limit 1) end,
      'invalidCursor',p_after_id is not null and not exists(select 1 from anchor)
    )
  );
end;
$$;

revoke all on function public.get_operator_document_register_page(uuid,text,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_document_register_page(uuid,text,uuid,uuid,integer) to authenticated;

commit;
