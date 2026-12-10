begin;

create index import_source_documents_page_idx on public.documents(organization_id,created_at desc,id desc)
  where property_id is null;

-- Bind the same organization-wide authority used by create_import_job. The invoker projection
-- below reads the document and version tables under the actor's current RLS policies.
create function private.enter_import_source_context(
  p_organization_id uuid,p_after_id uuid,p_document_id uuid,p_limit integer
)
returns void language plpgsql security definer set search_path='' as $$
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if not private.current_user_can_manage_portfolio_import(p_organization_id) then
    raise exception using errcode='42501',message='PROPERTY_SCOPE_DENIED';
  end if;
  if p_limit is null or p_limit not between 1 and 50
    or (p_after_id is not null and p_document_id is not null) then
    raise exception using errcode='22023',message='INVALID_IMPORT_SOURCE_REQUEST';
  end if;
end;
$$;

revoke all on function private.enter_import_source_context(uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function private.enter_import_source_context(uuid,uuid,uuid,integer) to authenticated;

create function public.get_operator_import_source_page(
  p_organization_id uuid,p_after_id uuid,p_document_id uuid,p_limit integer
)
returns jsonb language sql security invoker set search_path=''
begin atomic
  select private.enter_import_source_context(p_organization_id,p_after_id,p_document_id,p_limit);

  with eligible as not materialized (
    select d.id,d.title,d.created_at,v.id as version_id,v.version_number,v.original_filename
    from public.documents d
    join lateral (
      select candidate.id,candidate.version_number,candidate.original_filename
      from public.document_versions candidate
      where candidate.document_id=d.id and candidate.organization_id=d.organization_id
        and candidate.upload_status='clean'
        -- Keep the eligible media types aligned with src/lib/imports/source-mime.ts.
        and candidate.mime_type in (
          'text/csv','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        )
      order by candidate.version_number desc limit 1
    ) v on true
    where d.organization_id=p_organization_id and d.property_id is null
  ), anchor as (
    select id,created_at from eligible where id=p_after_id
  ), page_candidates as (
    select * from eligible
    where (p_document_id is null or id=p_document_id)
      and (p_after_id is null or (created_at,id)<(select created_at,id from anchor))
    order by created_at desc,id desc limit p_limit+1
  ), page as (
    select * from page_candidates order by created_at desc,id desc limit p_limit
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'title',title,'filename',original_filename,'versionId',version_id,'versionNumber',version_number
    ) order by created_at desc,id desc) from page),'[]'::jsonb),
    'nextId',case when (select count(*) from page_candidates)>p_limit
      then (select id from page order by created_at,id limit 1) end,
    'invalidCursor',p_after_id is not null and not exists(select 1 from anchor)
  );
end;

revoke all on function public.get_operator_import_source_page(uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_import_source_page(uuid,uuid,uuid,integer) to authenticated;

commit;
