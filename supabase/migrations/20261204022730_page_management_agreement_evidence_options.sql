begin;

create function public.get_management_agreement_evidence_options_page(
  p_organization_id uuid,p_property_id uuid,p_owner_entity_id uuid,p_book_id uuid,p_query text,
  p_after_version_id uuid,p_selected_version_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_query text:=lower(trim(coalesce(p_query,'')));
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 or length(v_query)>100 then
    raise exception using errcode='22023',message='INVALID_MANAGEMENT_AGREEMENT_QUERY';
  end if;
  if not private.has_property_access(p_property_id,'owner.manage') or not private.has_property_access(p_property_id,'finance.manage')
    or not (private.has_property_access(p_property_id,'documents.read') or private.has_property_access(p_property_id,'documents.manage')) then
    raise exception using errcode='42501',message='MANAGEMENT_AGREEMENT_SCOPE_DENIED';
  end if;
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then
    raise exception using errcode='42501',message='MFA_REQUIRED';
  end if;

  if not exists (
    select 1 from public.properties p
    join public.accounting_books b on b.organization_id=p.organization_id and b.id=p.accounting_book_id
      and b.operating_entity_id=p.operating_entity_id and b.status='open'
    join public.operating_entities m on m.organization_id=b.organization_id and m.id=b.operating_entity_id
      and m.status in ('draft','verification_required','active')
    join public.ownership_interests h on h.organization_id=p.organization_id and h.property_id=p.id
    join public.owner_entities o on o.organization_id=h.organization_id and o.id=h.owner_entity_id and o.status='active'
    where p.organization_id=p_organization_id and p.id=p_property_id and b.id=p_book_id and o.id=p_owner_entity_id
      and p.archived_at is null and p.status<>'archived'
  ) then raise exception using errcode='P0002',message='MANAGEMENT_AGREEMENT_OPTIONS_UNAVAILABLE'; end if;
  if not exists (select 1 from private.workspace_work_admission a where a.organization_id=p_organization_id and a.allows_new_work) then
    raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_WORKSPACE_READ_ONLY';
  end if;
  if not private.has_plan_entitlement(p_organization_id,'portal.owner.standard',false) then
    raise exception using errcode='23514',message='OWNER_PLAN_UNAVAILABLE';
  end if;

  return (
    with eligible as materialized (
      select f.id,doc.title,lower(f.original_filename) as search_filename,
        jsonb_build_object('id',f.id,'documentId',doc.id,'title',doc.title,'filename',f.original_filename,
          'sha256',lower(f.sha256_hex)) as item
      from public.documents doc join lateral (
        -- Select the latest version before applying scan and format predicates.
        select v.id,v.original_filename,v.sha256_hex,v.upload_status,v.mime_type,v.storage_bucket,v.size_bytes
        from public.document_versions v where v.organization_id=doc.organization_id and v.document_id=doc.id
        order by v.version_number desc limit 1
      ) f on true
      where doc.organization_id=p_organization_id and doc.property_id=p_property_id and doc.document_type='management_agreement'
        and doc.unit_id is null and doc.tenancy_id is null and doc.status='active' and doc.source='operator_supplied'
        and f.upload_status='clean' and f.mime_type='application/pdf' and f.storage_bucket='private-documents' and f.size_bytes>0
    ), matching as (
      select * from eligible where v_query='' or strpos(lower(title),v_query)>0 or strpos(search_filename,v_query)>0
    ), anchor as (
      select title,id from matching where id=p_after_version_id
    ), candidates as (
      select * from matching where p_after_version_id is null or (title,id)>(select title,id from anchor)
      order by title,id limit p_limit+1
    ), page as (
      select * from candidates order by title,id limit p_limit
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(item order by title,id) from page),'[]'::jsonb),
      'total',(select count(*) from matching),
      'nextId',case when (select count(*) from candidates)>p_limit then (
        select id from page order by title desc,id desc limit 1
      ) end,
      'selected',(select item from eligible where id=p_selected_version_id),
      'invalidCursor',p_after_version_id is not null and not exists(select 1 from anchor)
    )
  );
end;
$$;
revoke all on function public.get_management_agreement_evidence_options_page(uuid,uuid,uuid,uuid,text,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_management_agreement_evidence_options_page(uuid,uuid,uuid,uuid,text,uuid,uuid,integer)
  to authenticated;

commit;
