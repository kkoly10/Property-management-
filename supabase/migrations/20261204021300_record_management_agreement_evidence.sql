begin;

create table private.management_agreement_evidence (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  record_id uuid not null,
  revision integer not null check (revision>0),
  action text not null check (action in ('recorded','replaced','withdrawn')),
  property_id uuid not null,
  accounting_book_id uuid not null,
  owner_entity_id uuid not null,
  ownership_interest_id uuid not null,
  manager_entity_id uuid not null,
  owner_name text not null,
  manager_name text not null,
  document_version_id uuid not null,
  document_sha256 text not null check (document_sha256 ~ '^[0-9a-f]{64}$'),
  signed_on date not null,
  starts_on date not null,
  ends_on date check (ends_on is null or ends_on>=starts_on),
  review_version text not null,
  reason text,
  reviewed_by uuid not null references auth.users(id) on delete restrict,
  reviewed_at timestamptz not null default clock_timestamp(),
  operation_id uuid not null,
  request_hash text not null,
  unique (organization_id,record_id,revision),
  unique (organization_id,operation_id),
  foreign key (organization_id,property_id) references public.properties(organization_id,id),
  foreign key (organization_id,accounting_book_id) references public.accounting_books(organization_id,id),
  foreign key (organization_id,owner_entity_id) references public.owner_entities(organization_id,id),
  foreign key (organization_id,ownership_interest_id) references public.ownership_interests(organization_id,id),
  foreign key (organization_id,manager_entity_id) references public.operating_entities(organization_id,id),
  foreign key (organization_id,document_version_id) references public.document_versions(organization_id,id)
);
create index management_agreement_evidence_history
  on private.management_agreement_evidence(organization_id,owner_entity_id,property_id,reviewed_at desc,id desc);
create unique index management_agreement_evidence_exact_version
  on private.management_agreement_evidence(organization_id,property_id,owner_entity_id,document_version_id)
  where action<>'withdrawn';
alter table private.management_agreement_evidence enable row level security;
revoke all on private.management_agreement_evidence from public,anon,authenticated,service_role;

create function private.prevent_management_agreement_evidence_mutation()
returns trigger language plpgsql set search_path='' as $$
begin
  raise exception using errcode='55000',message='MANAGEMENT_AGREEMENT_EVIDENCE_IMMUTABLE';
end;
$$;
revoke all on function private.prevent_management_agreement_evidence_mutation() from public,anon,authenticated,service_role;
create trigger immutable_management_agreement_evidence before update or delete on private.management_agreement_evidence
  for each row execute function private.prevent_management_agreement_evidence_mutation();

-- Document-version inserts advance the same revision fence as the exact
-- evidence review. This covers a prior review snapshot as well as a live wait.
create function private.fence_management_agreement_upload()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.documents d where d.organization_id=new.organization_id and d.id=new.document_id
    and d.document_type='management_agreement' for no key update;
  if found then perform private.lock_authority_write('signed_document',new.document_id); end if;
  return new;
end;
$$;
revoke all on function private.fence_management_agreement_upload() from public,anon,authenticated,service_role;
create trigger fence_management_agreement_upload before insert on public.document_versions
  for each row execute function private.fence_management_agreement_upload();

create function private.protect_management_agreement_file_identity()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.documents d where d.document_type='management_agreement'
    and (d.id,d.organization_id) in ((old.document_id,old.organization_id),(new.document_id,new.organization_id))) then
    raise exception using errcode='55000',message='MANAGEMENT_AGREEMENT_FILE_IDENTITY_IMMUTABLE';
  end if;
  return new;
end;
$$;
revoke all on function private.protect_management_agreement_file_identity() from public,anon,authenticated,service_role;
create trigger protect_management_agreement_file_identity before update of id,organization_id,document_id,version_number,
  storage_bucket,storage_path,mime_type,size_bytes,sha256_hex on public.document_versions for each row when (
  (old.id,old.organization_id,old.document_id,old.version_number,old.storage_bucket,old.storage_path,old.mime_type,old.size_bytes,old.sha256_hex)
  is distinct from
  (new.id,new.organization_id,new.document_id,new.version_number,new.storage_bucket,new.storage_path,new.mime_type,new.size_bytes,new.sha256_hex)
) execute function private.protect_management_agreement_file_identity();

create function public.record_management_agreement_evidence(
  p_organization_id uuid,p_property_id uuid,p_owner_entity_id uuid,p_book_id uuid,
  p_record_id uuid,p_expected_revision integer,p_operation_id uuid,p_action text,
  p_interest_id uuid,p_document_version_id uuid,p_sha256 text,p_signed_on date,p_starts_on date,p_ends_on date,
  p_review_version text,p_confirmed boolean,p_reason text
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_previous private.management_agreement_evidence%rowtype;
  v_latest private.management_agreement_evidence%rowtype;
  v_evidence private.management_agreement_evidence%rowtype;
  v_property public.properties%rowtype;
  v_book public.accounting_books%rowtype;
  v_owner public.owner_entities%rowtype;
  v_manager public.operating_entities%rowtype;
  v_interest public.ownership_interests%rowtype;
  v_document_id uuid;
  v_file public.document_versions%rowtype;
  v_reason text:=nullif(trim(p_reason),'');
  v_hash text;
  v_response jsonb;
begin
  perform private.enter_organization_context(p_organization_id);
  if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then raise exception using errcode='42501',message='MFA_REQUIRED'; end if;
  perform private.lock_authority_write('staff',p_organization_id);
  if not private.has_property_access(p_property_id,'owner.manage') or not private.has_property_access(p_property_id,'finance.manage')
    or not (private.has_property_access(p_property_id,'documents.read') or private.has_property_access(p_property_id,'documents.manage')) then
    raise exception using errcode='42501',message='MANAGEMENT_AGREEMENT_SCOPE_DENIED';
  end if;
  if p_action is null or p_action not in ('recorded','replaced','withdrawn') or p_record_id is null or p_operation_id is null
    or p_expected_revision is null or p_expected_revision<0 or (p_expected_revision=0)<>(p_action='recorded')
    or (p_action<>'recorded' and (v_reason is null or length(v_reason) not between 8 and 300))
    or (p_action='recorded' and v_reason is not null) then
    raise exception using errcode='22023',message='INVALID_MANAGEMENT_AGREEMENT_EVIDENCE';
  end if;
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_property_id,p_owner_entity_id,p_book_id,p_record_id,p_expected_revision,
    p_action,p_interest_id,p_document_version_id,lower(p_sha256),p_signed_on,p_starts_on,p_ends_on,p_review_version,p_confirmed,v_reason)::text,'UTF8')),'hex');
  select * into v_previous from private.management_agreement_evidence e
  where e.organization_id=p_organization_id and e.operation_id=p_operation_id;
  if found then
    if v_previous.reviewed_by<>v_actor or v_previous.request_hash<>v_hash then
      raise exception using errcode='23505',message='MANAGEMENT_AGREEMENT_RETRY_CONFLICT';
    end if;
    return jsonb_build_object('id',v_previous.id,'recordId',v_previous.record_id,'revision',v_previous.revision,'action',v_previous.action);
  end if;
  if not private.lock_workspace_open_for_new_work(p_organization_id) then
    raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_WORKSPACE_READ_ONLY';
  end if;
  if p_action<>'withdrawn' and not private.has_plan_entitlement(p_organization_id,'portal.owner.standard',false) then
    raise exception using errcode='23514',message='OWNER_PLAN_UNAVAILABLE';
  end if;
  perform private.lock_authority_write('property_ownership',p_property_id);
  select * into v_latest from private.management_agreement_evidence e
  where e.organization_id=p_organization_id and e.record_id=p_record_id order by e.revision desc limit 1;
  if (found and (v_latest.property_id,v_latest.owner_entity_id,v_latest.accounting_book_id)
      is distinct from (p_property_id,p_owner_entity_id,p_book_id))
    or coalesce(v_latest.revision,0)<>p_expected_revision or v_latest.action='withdrawn' then
    raise exception using errcode='40001',message='MANAGEMENT_AGREEMENT_REVISION_CONFLICT';
  end if;

  if p_action='withdrawn' then
    if num_nonnulls(p_interest_id,p_document_version_id,p_sha256,p_signed_on,p_starts_on,p_ends_on,p_review_version)<>0
      or p_confirmed is distinct from false then
      raise exception using errcode='22023',message='INVALID_MANAGEMENT_AGREEMENT_EVIDENCE';
    end if;
    v_evidence:=v_latest;
  else
    if p_confirmed is distinct from true or p_review_version is distinct from 'management_agreement_evidence@1'
      or p_interest_id is null or p_document_version_id is null or coalesce(p_sha256,'') !~ '^[0-9a-fA-F]{64}$'
      or p_signed_on is null or not isfinite(p_signed_on) or p_starts_on is null or not isfinite(p_starts_on)
      or (p_ends_on is not null and (not isfinite(p_ends_on) or p_ends_on<p_starts_on)) then
      raise exception using errcode='22023',message='INVALID_MANAGEMENT_AGREEMENT_EVIDENCE';
    end if;
    select * into v_property from public.properties p where p.organization_id=p_organization_id and p.id=p_property_id
      and p.accounting_book_id=p_book_id and p.archived_at is null and p.status<>'archived' for share;
    if not found then raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_CONTEXT_CHANGED'; end if;
    select * into v_book from public.accounting_books b where b.organization_id=p_organization_id and b.id=p_book_id
      and b.operating_entity_id=v_property.operating_entity_id and b.status='open' for share;
    if not found then raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_CONTEXT_CHANGED'; end if;
    select * into v_manager from public.operating_entities m where m.organization_id=p_organization_id
      and m.id=v_book.operating_entity_id and m.status in ('draft','verification_required','active') for share;
    if not found or (v_latest.manager_entity_id is not null and v_latest.manager_entity_id<>v_manager.id) then
      raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_CONTEXT_CHANGED';
    end if;
    select * into v_owner from public.owner_entities o where o.organization_id=p_organization_id and o.id=p_owner_entity_id
      and o.status='active' for share;
    if not found then raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_CONTEXT_CHANGED'; end if;
    select * into v_interest from public.ownership_interests i where i.organization_id=p_organization_id and i.id=p_interest_id
      and i.owner_entity_id=p_owner_entity_id and i.property_id=p_property_id
      and i.effective_from<=p_starts_on and (i.effective_to is null or p_ends_on<=i.effective_to) for share;
    if not found or p_signed_on>(now() at time zone v_property.time_zone)::date then
      raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_DATES_UNAVAILABLE';
    end if;

    select d.id into v_document_id from public.documents d join public.document_versions f
      on f.organization_id=d.organization_id and f.document_id=d.id
    where d.organization_id=p_organization_id and d.property_id=p_property_id and d.document_type='management_agreement'
      and d.unit_id is null and d.tenancy_id is null and d.status='active' and f.id=p_document_version_id
      and d.source='operator_supplied' for no key update of d;
    if not found then raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_PDF_UNAVAILABLE'; end if;
    perform private.lock_authority_write('signed_document',v_document_id);
    select * into v_file from public.document_versions f where f.organization_id=p_organization_id and f.document_id=v_document_id
      and f.id=p_document_version_id and f.mime_type='application/pdf' and f.storage_bucket='private-documents'
      and f.upload_status='clean' and lower(f.sha256_hex)=lower(p_sha256) and f.size_bytes>0 for share;
    if not found or exists(select 1 from public.document_versions f where f.document_id=v_document_id
      and f.organization_id=p_organization_id and f.version_number>v_file.version_number) then
      raise exception using errcode='23514',message='MANAGEMENT_AGREEMENT_PDF_UNAVAILABLE';
    end if;
    v_evidence.organization_id:=p_organization_id;
    v_evidence.property_id:=v_property.id;
    v_evidence.accounting_book_id:=v_book.id;
    v_evidence.owner_entity_id:=v_owner.id;
    v_evidence.ownership_interest_id:=v_interest.id;
    v_evidence.manager_entity_id:=v_manager.id;
    v_evidence.owner_name:=v_owner.display_name;
    v_evidence.manager_name:=v_manager.legal_name;
    v_evidence.document_version_id:=v_file.id;
    v_evidence.document_sha256:=lower(v_file.sha256_hex);
    v_evidence.signed_on:=p_signed_on;
    v_evidence.starts_on:=p_starts_on;
    v_evidence.ends_on:=p_ends_on;
    v_evidence.review_version:=p_review_version;
  end if;

  insert into private.management_agreement_evidence(organization_id,record_id,revision,action,property_id,accounting_book_id,
    owner_entity_id,ownership_interest_id,manager_entity_id,owner_name,manager_name,document_version_id,document_sha256,signed_on,
    starts_on,ends_on,review_version,reason,reviewed_by,operation_id,request_hash)
  values(p_organization_id,p_record_id,p_expected_revision+1,p_action,v_evidence.property_id,v_evidence.accounting_book_id,
    v_evidence.owner_entity_id,v_evidence.ownership_interest_id,v_evidence.manager_entity_id,v_evidence.owner_name,v_evidence.manager_name,
    v_evidence.document_version_id,v_evidence.document_sha256,v_evidence.signed_on,v_evidence.starts_on,v_evidence.ends_on,
    v_evidence.review_version,v_reason,v_actor,p_operation_id,v_hash) returning * into v_evidence;
  v_response:=jsonb_build_object('id',v_evidence.id,'recordId',p_record_id,'revision',v_evidence.revision,'action',p_action);
  insert into audit.audit_events(organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,reason,after_data)
  values(p_organization_id,v_actor,'user','management_agreement.evidence_'||p_action,'management_agreement_evidence',v_evidence.id,
    p_operation_id,v_reason,v_response||jsonb_build_object('propertyId',v_evidence.property_id,'bookId',v_evidence.accounting_book_id,
      'ownerId',v_evidence.owner_entity_id,'managerEntityId',v_evidence.manager_entity_id,'documentVersionId',v_evidence.document_version_id,
      'sha256',v_evidence.document_sha256,'reviewVersion',v_evidence.review_version,'signedOn',v_evidence.signed_on,
      'startsOn',v_evidence.starts_on,'endsOn',v_evidence.ends_on));
  return v_response;
end;
$$;

create function public.get_management_agreement_evidence(
  p_organization_id uuid,p_property_id uuid,p_owner_entity_id uuid,p_before uuid default null,p_query text default ''
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_property public.properties%rowtype;
  v_owner public.owner_entities%rowtype;
  v_manager public.operating_entities%rowtype;
  v_book public.accounting_books%rowtype;
  v_cursor timestamptz;
  v_query text:=lower(trim(coalesce(p_query,'')));
  v_items jsonb;
  v_next uuid;
begin
  perform private.enter_organization_context(p_organization_id);
  if length(v_query)>100 then raise exception using errcode='22023',message='INVALID_MANAGEMENT_AGREEMENT_QUERY'; end if;
  select * into v_property from public.properties p where p.organization_id=p_organization_id and p.id=p_property_id
    and (private.has_property_access(p.id,'owner.read') or private.has_property_access(p.id,'owner.manage'))
    and (private.has_property_access(p.id,'finance.read') or private.has_property_access(p.id,'finance.manage'))
    and (private.has_property_access(p.id,'documents.read') or private.has_property_access(p.id,'documents.manage'));
  if not found then return null; end if;
  select * into v_owner from public.owner_entities o where o.organization_id=p_organization_id and o.id=p_owner_entity_id;
  if not found or (not exists(select 1 from public.ownership_interests i where i.organization_id=p_organization_id
    and i.property_id=p_property_id and i.owner_entity_id=p_owner_entity_id)
    and not exists(select 1 from private.management_agreement_evidence e where e.organization_id=p_organization_id
      and e.property_id=p_property_id and e.owner_entity_id=p_owner_entity_id)) then return null; end if;
  select * into v_book from public.accounting_books b where b.organization_id=p_organization_id and b.id=v_property.accounting_book_id;
  select * into v_manager from public.operating_entities m where m.organization_id=p_organization_id and m.id=v_property.operating_entity_id;
  if p_before is not null then
    select e.reviewed_at into v_cursor from private.management_agreement_evidence e where e.organization_id=p_organization_id
      and e.property_id=p_property_id and e.owner_entity_id=p_owner_entity_id and e.id=p_before;
    if not found then raise exception using errcode='22023',message='INVALID_MANAGEMENT_AGREEMENT_QUERY'; end if;
  end if;
  with page as (
    select e.*,row_number() over(order by e.reviewed_at desc,e.id desc) as ordinal
    from private.management_agreement_evidence e where e.organization_id=p_organization_id and e.property_id=p_property_id
      and e.owner_entity_id=p_owner_entity_id and (p_before is null or (e.reviewed_at,e.id)<(v_cursor,p_before))
    order by e.reviewed_at desc,e.id desc limit 26
  ) select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'recordId',e.record_id,'revision',e.revision,'action',e.action,
      'bookId',e.accounting_book_id,'ownerName',e.owner_name,'managerName',e.manager_name,'documentVersionId',e.document_version_id,
      'documentId',f.document_id,'sha256',e.document_sha256,'signedOn',e.signed_on,'startsOn',e.starts_on,'endsOn',e.ends_on,'reason',e.reason,
      'reviewedAt',e.reviewed_at,'current',not exists(select 1 from private.management_agreement_evidence newer
        where newer.organization_id=e.organization_id and newer.record_id=e.record_id and newer.revision>e.revision),
      'fileAvailable',f.upload_status='clean' and lower(f.sha256_hex)=e.document_sha256) order by e.ordinal)
      filter (where e.ordinal<=25),'[]'::jsonb),
    case when count(*)>25 then (array_agg(e.id order by e.ordinal))[25] end
    into v_items,v_next from page e join public.document_versions f on f.organization_id=e.organization_id and f.id=e.document_version_id;
  return jsonb_build_object('ownerName',v_owner.display_name,'propertyName',v_property.name,'bookId',v_book.id,'bookName',v_book.name,
    'managerName',v_manager.legal_name,'records',v_items,'nextId',v_next,
    'canManage',private.has_property_access(p_property_id,'owner.manage') and private.has_property_access(p_property_id,'finance.manage')
      and exists(select 1 from private.workspace_work_admission a where a.organization_id=p_organization_id and a.allows_new_work),
    'planAllowsRecording',private.has_plan_entitlement(p_organization_id,'portal.owner.standard',false),
    'hasMfa',coalesce(auth.jwt()->>'aal','aal1')='aal2',
    'interests',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'startsOn',i.effective_from,'endsOn',i.effective_to)
      order by i.effective_from desc) from public.ownership_interests i where i.organization_id=p_organization_id
      and i.property_id=p_property_id and i.owner_entity_id=p_owner_entity_id),'[]'::jsonb),
    'documents',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'documentId',d.document_id,'title',d.title,'filename',d.original_filename,'sha256',d.sha256_hex)
      order by d.title,d.id) from (
        select f.id,f.document_id,doc.title,f.original_filename,lower(f.sha256_hex) as sha256_hex
        from public.documents doc join lateral (select * from public.document_versions v where v.organization_id=doc.organization_id
          and v.document_id=doc.id order by v.version_number desc limit 1) f on true
        where doc.organization_id=p_organization_id and doc.property_id=p_property_id and doc.document_type='management_agreement'
          and doc.tenancy_id is null and doc.unit_id is null and doc.status='active' and doc.source='operator_supplied'
          and f.upload_status='clean' and f.mime_type='application/pdf' and f.storage_bucket='private-documents' and f.size_bytes>0
          and (v_query='' or strpos(lower(doc.title),v_query)>0 or strpos(lower(f.original_filename),v_query)>0)
        order by doc.title,f.id limit 30
      ) d),'[]'::jsonb));
end;
$$;

revoke all on function public.record_management_agreement_evidence(uuid,uuid,uuid,uuid,uuid,integer,uuid,text,uuid,uuid,text,date,date,date,text,boolean,text)
  from public,anon,service_role;
grant execute on function public.record_management_agreement_evidence(uuid,uuid,uuid,uuid,uuid,integer,uuid,text,uuid,uuid,text,date,date,date,text,boolean,text)
  to authenticated;
revoke all on function public.get_management_agreement_evidence(uuid,uuid,uuid,uuid,text) from public,anon,service_role;
grant execute on function public.get_management_agreement_evidence(uuid,uuid,uuid,uuid,text) to authenticated;

commit;
