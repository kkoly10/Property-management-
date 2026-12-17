-- W1: Browse exact signed-evidence versions without relying on a workspace preview.
begin;

create index documents_lease_choice_order_idx
  on public.documents(organization_id,property_id,created_at desc,id desc)
  where status='active' and document_type in ('lease','signed_lease');

create function public.get_lease_setup_document_page(
  p_organization_id uuid,p_unit_id uuid,p_setup_id uuid,p_query text,p_after_document_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_property_id uuid;
  v_tenancy_id uuid;
  v_query text:=lower(trim(coalesce(p_query,'')));
  v_after_created_at timestamptz;
begin
  v_property_id:=private.require_application_episode_scope(p_organization_id,p_unit_id,p_setup_id,null);
  if length(v_query)>100 or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_CHOICE_PAGE';
  end if;
  if p_setup_id is not null then
    select (s.result->>'tenancyId')::uuid into v_tenancy_id from private.homeowner_lease_setups s
    where s.id=p_setup_id and s.organization_id=p_organization_id and s.unit_id=p_unit_id and s.actor_user_id=(select auth.uid());
    if not found then raise exception using errcode='P0002',message='SETUP_NOT_FOUND'; end if;
  end if;
  if p_after_document_id is not null then
    select d.created_at into v_after_created_at from public.documents d
    where d.id=p_after_document_id and d.organization_id=p_organization_id and d.property_id=v_property_id
      and (d.unit_id is null or d.unit_id=p_unit_id) and d.status='active' and d.document_type in ('lease','signed_lease')
      and (d.tenancy_id is null or d.tenancy_id=v_tenancy_id);
    if not found then raise exception using errcode='22023',message='INVALID_AGREEMENT_CHOICE_CURSOR'; end if;
  end if;

  return (
    with matching as (
      select d.id as document_id,d.created_at,d.title,dv.id as version_id,dv.original_filename,dv.upload_status
      from public.documents d
      join lateral (
        select v.id,v.original_filename,v.upload_status
        from public.document_versions v where v.document_id=d.id and v.organization_id=d.organization_id
        order by v.version_number desc limit 1
      ) dv on true
      where d.organization_id=p_organization_id and d.property_id=v_property_id
        and (d.unit_id is null or d.unit_id=p_unit_id) and d.document_type in ('lease','signed_lease') and d.status='active'
        and (d.tenancy_id is null or d.tenancy_id=v_tenancy_id)
        and (v_query='' or strpos(lower(d.title),v_query)>0 or strpos(lower(dv.original_filename),v_query)>0)
    ), candidates as (
      select * from matching
      where p_after_document_id is null or (created_at,document_id)<(v_after_created_at,p_after_document_id)
      order by created_at desc,document_id desc limit p_limit+1
    ), page as (
      select * from candidates order by created_at desc,document_id desc limit p_limit
    )
    select jsonb_build_object(
      'total',(select count(*) from matching),
      'items',coalesce((
        select jsonb_agg(jsonb_build_object(
          'documentId',d.document_id,'versionId',d.version_id,'filename',d.original_filename,'title',d.title,
          'status',d.upload_status,'scanState',(select sj.status from private.document_scan_jobs sj
            where sj.document_version_id=d.version_id order by sj.created_at desc,sj.id desc limit 1)
        ) order by d.created_at desc,d.document_id desc) from page d
      ),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>p_limit
        then (select document_id from page order by created_at,document_id limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_lease_setup_document_page(uuid,uuid,uuid,text,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_lease_setup_document_page(uuid,uuid,uuid,text,uuid,integer) to authenticated;

create function public.get_homeowner_lease_episode_history(
  p_organization_id uuid,p_unit_id uuid,p_after_setup_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_after_updated_at timestamptz;
begin
  perform private.require_homeowner_lease_scope(p_organization_id,p_unit_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_EPISODE_PAGE';
  end if;
  if p_after_setup_id is not null then
    select s.updated_at into v_after_updated_at from private.homeowner_lease_setups s
    where s.id=p_after_setup_id and s.organization_id=p_organization_id and s.unit_id=p_unit_id
      and s.actor_user_id=(select auth.uid()) and s.status='activated';
    if not found then raise exception using errcode='22023',message='INVALID_EPISODE_CURSOR'; end if;
  end if;
  return (
    with scoped as (
      select s.id,s.updated_at,s.draft->>'householdName' as household_name,s.draft->>'startDate' as start_date,t.status
      from private.homeowner_lease_setups s
      join public.tenancies t on t.organization_id=s.organization_id and t.id=(s.result->>'tenancyId')::uuid
      where s.organization_id=p_organization_id and s.unit_id=p_unit_id
        and s.actor_user_id=(select auth.uid()) and s.status='activated'
    ), candidates as (
      select * from scoped
      where p_after_setup_id is null or (updated_at,id)<(v_after_updated_at,p_after_setup_id)
      order by updated_at desc,id desc limit p_limit+1
    ), page as (
      select * from candidates order by updated_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'total',(select count(*) from scoped),
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'setupId',id,'householdName',household_name,'startDate',start_date,'possessionStatus',status
      ) order by updated_at desc,id desc) from page),'[]'::jsonb),
      'nextId',case when (select count(*) from candidates)>p_limit
        then (select id from page order by updated_at,id limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_homeowner_lease_episode_history(uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_homeowner_lease_episode_history(uuid,uuid,uuid,integer) to authenticated;

create function public.get_imported_tenancy_agreement_page(
  p_organization_id uuid,p_tenancy_id uuid,p_query text,p_after_version_id uuid,p_focus_version_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_tenancy public.tenancies%rowtype;
  v_lease public.leases%rowtype;
  v_query text:=lower(trim(coalesce(p_query,'')));
begin
  perform private.enter_organization_context(p_organization_id);
  if length(v_query)>100 or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_AGREEMENT_CHOICE_PAGE';
  end if;
  select * into v_tenancy from public.tenancies t where t.organization_id=p_organization_id and t.id=p_tenancy_id
    and private.has_property_access(t.property_id,'lease.manage') and private.has_property_access(t.property_id,'documents.manage');
  if not found then return null; end if;
  select * into v_lease from public.leases l where l.organization_id=p_organization_id and l.id=v_tenancy.lease_id and l.source='imported';
  if not found then return null; end if;
  if v_lease.signed_document_version_id is not null then
    return jsonb_build_object('unitId',v_tenancy.unit_id,'versionId',v_lease.signed_document_version_id,
      'choices','[]'::jsonb,'total',0,'selected',null,'nextId',null);
  end if;
  if v_tenancy.status='closed' or v_lease.status<>'active' then return null; end if;

  return (
    with scoped as (
      select v.id,v.uploaded_at,lower(d.title) as normalized_title,lower(v.original_filename) as normalized_filename,
        jsonb_build_object('versionId',v.id,'title',d.title,'filename',v.original_filename,'version',v.version_number) as item
      from public.documents d
      join lateral (
        select dv.id,dv.uploaded_at,dv.original_filename,dv.version_number,dv.upload_status,dv.storage_bucket,dv.mime_type
        from public.document_versions dv where dv.organization_id=d.organization_id and dv.document_id=d.id
        order by dv.version_number desc limit 1
      ) v on true
      where d.organization_id=p_organization_id and d.property_id=v_tenancy.property_id and d.unit_id=v_tenancy.unit_id
        and d.status='active' and d.document_type in ('lease','signed_lease') and (d.tenancy_id is null or d.tenancy_id=p_tenancy_id)
        and v.upload_status='clean' and v.storage_bucket='private-documents' and v.mime_type='application/pdf'
        and not exists (select 1 from private.rental_agreement_filings f where f.document_id=d.id)
    ), matching as (
      select id,uploaded_at,item from scoped
      where v_query='' or strpos(normalized_title,v_query)>0 or strpos(normalized_filename,v_query)>0
    ), candidates as (
      select id,uploaded_at,item from matching
      where p_after_version_id is null or (uploaded_at,id)<(
        select uploaded_at,id from matching where id=p_after_version_id
      )
      order by uploaded_at desc,id desc limit p_limit+1
    ), page as (
      select * from candidates order by uploaded_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'unitId',v_tenancy.unit_id,'versionId',null,
      'total',(select count(*) from matching),
      'choices',coalesce((select jsonb_agg(item order by uploaded_at desc,id desc) from page),'[]'::jsonb),
      'selected',(select item from scoped where id=p_focus_version_id),
      'nextId',case when (select count(*) from candidates)>p_limit
        then (select id from page order by uploaded_at,id limit 1) end
    )
  );
end;
$$;
revoke all on function public.get_imported_tenancy_agreement_page(uuid,uuid,text,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_imported_tenancy_agreement_page(uuid,uuid,text,uuid,uuid,integer) to authenticated;

commit;
