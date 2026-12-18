begin;

-- Owners were told how many evidence files sat on an approval request and to ask the property team for
-- copies: nothing served those files to an owner. Evidence belongs to the work order the request is
-- about (private.work_order_evidence), which is exactly what the request's evidenceCount already counts.
--
-- One private projection decides, for every evidence file on a request, whether it may be released:
-- the document must still be the active work-order evidence of that property, and its CURRENT version
-- (highest version_number) must have passed malware scanning (upload_status='clean'). A newer version
-- that is still quarantined or scanning withholds the file; an older clean version is never served in
-- its place. The owner list and the single-file release both read this projection, so the page can
-- never offer a file the release refuses, or the reverse.
create function private.owner_approval_evidence_files(p_approval_id uuid)
returns table (
  document_id uuid,
  title text,
  version_id uuid,
  storage_bucket text,
  storage_path text,
  mime_type text,
  size_bytes bigint,
  original_filename text,
  uploaded_at timestamptz,
  availability text
)
language sql stable set search_path='' as $$
  select d.id,d.title,v.id,v.storage_bucket,v.storage_path,v.mime_type,v.size_bytes,v.original_filename,v.uploaded_at,
    case
      when d.status<>'active' or d.document_type<>'work_order_evidence'
        or d.property_id is distinct from r.property_id then 'unavailable'
      when v.upload_status='clean' then 'available'
      when v.upload_status in ('quarantined','scanning') then 'checking'
      else 'unavailable'
    end
  from public.owner_approval_requests r
  join private.work_order_evidence e
    on e.organization_id=r.organization_id and e.work_order_id=r.work_order_id
  join public.documents d
    on d.organization_id=e.organization_id and d.id=e.document_id
  join lateral (
    select dv.id,dv.storage_bucket,dv.storage_path,dv.mime_type,dv.size_bytes,dv.original_filename,dv.uploaded_at,dv.upload_status
    from public.document_versions dv
    where dv.organization_id=d.organization_id and dv.document_id=d.id
    order by dv.version_number desc
    limit 1
  ) v on true
  where r.id=p_approval_id
$$;
revoke all on function private.owner_approval_evidence_files(uuid) from public,anon,authenticated,service_role;

-- The owner detail read keeps its exact authorization and its `items` output, and adds `evidence`:
-- per-file metadata for the page. No storage coordinates and no file name leave through this read.
create or replace function public.get_owner_approval_detail(p_approval_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with visible as materialized (
    select r.id
    from public.owner_approval_requests r
    where r.id=p_approval_id and private.is_owner_entity_for_property(r.owner_entity_id,r.property_id)
  )
  select jsonb_build_object(
    'items',coalesce((
      select jsonb_build_array(private.owner_approval_item(v.id)) from visible v
    ),'[]'::jsonb),
    'evidence',coalesce((
      select jsonb_agg(jsonb_build_object(
        'documentId',f.document_id,
        'title',f.title,
        'mimeType',f.mime_type,
        'sizeBytes',f.size_bytes,
        'uploadedAt',f.uploaded_at,
        'availability',f.availability
      ) order by f.uploaded_at,f.document_id)
      from visible v
      cross join lateral private.owner_approval_evidence_files(v.id) f
    ),'[]'::jsonb)
  )
$$;
revoke all on function public.get_owner_approval_detail(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_owner_approval_detail(uuid) to authenticated;

-- Releases the storage coordinates of ONE evidence file to the owner the request is addressed to, so
-- the server can sign a short-lived URL. Same gate as the detail read (an active relationship to the
-- request's active owner entity with an ownership interest in that property in effect today), plus the
-- file must be attached to that request's work order in the same organization and be released by the
-- scan gate above. Every refusal -- someone else's request, a file on another work order or in another
-- organization, a file still being scanned, rejected or withdrawn -- raises the same not-found error,
-- so the answer never tells a caller whether a request or file exists.
create function public.get_owner_approval_evidence_file(p_approval_request_id uuid,p_document_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_file record;
begin
  if auth.uid() is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;

  select f.document_id,f.version_id,f.original_filename,f.mime_type,f.storage_bucket,f.storage_path
  into v_file
  from public.owner_approval_requests r
  cross join lateral private.owner_approval_evidence_files(r.id) f
  where r.id=p_approval_request_id
    and private.is_owner_entity_for_property(r.owner_entity_id,r.property_id)
    and f.document_id=p_document_id
    and f.availability='available';
  if not found then
    raise exception using errcode='P0002',message='OWNER_APPROVAL_EVIDENCE_NOT_FOUND';
  end if;

  return jsonb_build_object(
    'documentId',v_file.document_id,
    'versionId',v_file.version_id,
    'fileName',v_file.original_filename,
    'mimeType',v_file.mime_type,
    'storageBucket',v_file.storage_bucket,
    'storagePath',v_file.storage_path
  );
end;
$$;
revoke all on function public.get_owner_approval_evidence_file(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_owner_approval_evidence_file(uuid,uuid) to authenticated;

commit;
