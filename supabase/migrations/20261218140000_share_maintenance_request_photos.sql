begin;

-- Residents attach photos to a maintenance request (private.maintenance_request_evidence), and they are
-- scanned like every upload. Nobody else could open them: the operator request page showed a count, and
-- the owner deciding on that repair's cost saw "0 files", because the owner evidence list read only the
-- files staff attach to the work order (found in the 2026-12-18 pilot walkthrough).
--
-- One private projection decides, per photo, whether it may be released, by the same rule the owner
-- evidence files already follow (20261217120000): the document must still be the request's active
-- maintenance photo for that property, an image, and its CURRENT version (highest version_number) must
-- have passed scanning. A newer version still being checked withholds the photo; an older clean version
-- is never served in its place. Every list and every release reads this one projection.
--
-- Who sees them:
-- * Staff who may read or manage maintenance on the request's property (maintenance.read/.manage) --
--   the same people who can already open the request.
-- * An owner, only through an approval request addressed to them for a repair on that request, while
--   the owner holds the property: the owner is being asked to pay for the repair and needs to see the
--   problem. Owners never browse resident requests, and they receive neither the resident's file name
--   nor the title the resident's upload carried; the resident is told at upload who sees the photos.
--
-- Also: the owner approval item gains the property's time zone (its page printed server UTC with no zone
-- label), its evidence count includes the resident's photos, and the operator payment detail gains the
-- property's time zone for the same reason.

create function private.maintenance_request_photo_files(p_request_id uuid)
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
      when d.status<>'active' or d.document_type<>'maintenance_evidence'
        or d.property_id is distinct from mr.property_id
        or v.mime_type not in ('image/png','image/jpeg') then 'unavailable'
      when v.upload_status='clean' then 'available'
      when v.upload_status in ('quarantined','scanning') then 'checking'
      else 'unavailable'
    end
  from public.maintenance_requests mr
  join private.maintenance_request_evidence e
    on e.organization_id=mr.organization_id and e.maintenance_request_id=mr.id
  join public.documents d
    on d.organization_id=e.organization_id and d.id=e.document_id
  join lateral (
    select dv.id,dv.storage_bucket,dv.storage_path,dv.mime_type,dv.size_bytes,dv.original_filename,dv.uploaded_at,dv.upload_status
    from public.document_versions dv
    where dv.organization_id=d.organization_id and dv.document_id=d.id
    order by dv.version_number desc
    limit 1
  ) v on true
  where mr.id=p_request_id
$$;
revoke all on function private.maintenance_request_photo_files(uuid) from public,anon,authenticated,service_role;

-- Staff list: metadata only, never storage coordinates or the resident's file name. Someone without
-- maintenance access to the request's property gets an empty list, exactly as if it had no photos.
create function public.get_maintenance_request_photos(p_organization_id uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.enter_organization_context(p_organization_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'documentId',f.document_id,
      'mimeType',f.mime_type,
      'sizeBytes',f.size_bytes,
      'uploadedAt',f.uploaded_at,
      'availability',f.availability
    ) order by f.uploaded_at,f.document_id)
    from public.maintenance_requests mr
    cross join lateral private.maintenance_request_photo_files(mr.id) f
    where mr.organization_id=p_organization_id and mr.id=p_request_id
      and (private.has_property_access(mr.property_id,'maintenance.read')
        or private.has_property_access(mr.property_id,'maintenance.manage'))
  ),'[]'::jsonb);
end;
$$;
revoke all on function public.get_maintenance_request_photos(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_maintenance_request_photos(uuid,uuid) to authenticated;

-- Staff release of ONE photo's storage coordinates, so the server can sign a short-lived URL. Every
-- refusal -- another organization, no maintenance access to the property, a file on another request,
-- one still being scanned or rejected -- raises the same not-found error.
create function public.get_maintenance_request_photo_file(p_organization_id uuid,p_request_id uuid,p_document_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_file record;
begin
  perform private.enter_organization_context(p_organization_id);
  select f.document_id,f.version_id,f.mime_type,f.storage_bucket,f.storage_path into v_file
  from public.maintenance_requests mr
  cross join lateral private.maintenance_request_photo_files(mr.id) f
  where mr.organization_id=p_organization_id and mr.id=p_request_id
    and (private.has_property_access(mr.property_id,'maintenance.read')
      or private.has_property_access(mr.property_id,'maintenance.manage'))
    and f.document_id=p_document_id
    and f.availability='available';
  if not found then
    raise exception using errcode='P0002',message='MAINTENANCE_PHOTO_NOT_FOUND';
  end if;
  return jsonb_build_object(
    'documentId',v_file.document_id,
    'versionId',v_file.version_id,
    'fileName','photo-'||left(v_file.document_id::text,8)||case v_file.mime_type when 'image/png' then '.png' else '.jpg' end,
    'mimeType',v_file.mime_type,
    'storageBucket',v_file.storage_bucket,
    'storagePath',v_file.storage_path
  );
end;
$$;
revoke all on function public.get_maintenance_request_photo_file(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_maintenance_request_photo_file(uuid,uuid,uuid) to authenticated;

-- The owner projection now also carries the resident's photos for the request the work order serves,
-- marked by source. Its callers below are re-created against the new shape.
drop function private.owner_approval_evidence_files(uuid);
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
  availability text,
  source text
)
language sql stable set search_path='' as $$
  select d.id,d.title,v.id,v.storage_bucket,v.storage_path,v.mime_type,v.size_bytes,v.original_filename,v.uploaded_at,
    case
      when d.status<>'active' or d.document_type<>'work_order_evidence'
        or d.property_id is distinct from r.property_id then 'unavailable'
      when v.upload_status='clean' then 'available'
      when v.upload_status in ('quarantined','scanning') then 'checking'
      else 'unavailable'
    end,
    'work_order'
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
  union all
  select f.document_id,null,f.version_id,f.storage_bucket,f.storage_path,f.mime_type,f.size_bytes,
    'resident-photo-'||left(f.document_id::text,8)||case f.mime_type when 'image/png' then '.png' else '.jpg' end,
    f.uploaded_at,
    case when w.property_id is distinct from r.property_id then 'unavailable' else f.availability end,
    'resident'
  from public.owner_approval_requests r
  join public.work_orders w on w.organization_id=r.organization_id and w.id=r.work_order_id
  cross join lateral private.maintenance_request_photo_files(w.maintenance_request_id) f
  where r.id=p_approval_id
$$;
revoke all on function private.owner_approval_evidence_files(uuid) from public,anon,authenticated,service_role;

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
        'availability',f.availability,
        'source',f.source
      ) order by f.source,f.uploaded_at,f.document_id)
      from visible v
      cross join lateral private.owner_approval_evidence_files(v.id) f
    ),'[]'::jsonb)
  )
$$;
revoke all on function public.get_owner_approval_detail(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_owner_approval_detail(uuid) to authenticated;

create or replace function public.get_owner_approval_evidence_file(p_approval_request_id uuid,p_document_id uuid)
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

create or replace function private.owner_approval_item(p_approval_id uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
      'approvalRequestId',r.id,
      'ownerEntityId',r.owner_entity_id,
      'ownerName',oe.display_name,
      'propertyName',p.name,
      'unitCode',u.unit_code,
      'workOrderId',w.id,
      'workOrderReference',w.public_reference,
      'workOrderStatus',w.status,
      'scope',w.scope,
      'approvalType',r.approval_type,
      'amountMinor',r.amount_minor,
      'currencyCode',r.currency_code,
      'evidenceCount',(select count(*) from private.work_order_evidence e where e.work_order_id=w.id)
        +(select count(*) from private.maintenance_request_evidence me
          where me.organization_id=w.organization_id and me.maintenance_request_id=w.maintenance_request_id),
      'propertyTimeZone',p.time_zone,
      'status',r.status,
      'reason',d.reason,
      'requestedAt',r.requested_at,
      'decidedAt',r.decided_at,
      'version',r.version
    )
  from public.owner_approval_requests r
  join public.owner_entities oe on oe.id=r.owner_entity_id and oe.organization_id=r.organization_id
  join public.properties p on p.id=r.property_id and p.organization_id=r.organization_id
  join public.work_orders w on w.id=r.work_order_id and w.organization_id=r.organization_id
  left join public.units u on u.id=w.unit_id and u.organization_id=w.organization_id
  left join public.owner_approval_decisions d on d.approval_request_id=r.id
  where r.id=p_approval_id
$$;
revoke all on function private.owner_approval_item(uuid) from public,anon,authenticated,service_role;

create or replace function public.get_payment_detail(p_organization_id uuid,p_payment_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_detail jsonb;
  v_payment public.payments%rowtype;
  v_property_id uuid;
  v_unapplied bigint;
  v_can_manage boolean;
  v_editable boolean;
  v_corrections jsonb;
  v_allocations jsonb := '[]'::jsonb;
  v_applications jsonb := '[]'::jsonb;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  v_detail := public.get_payment_detail(p_payment_id);
  select p.* into strict v_payment from public.payments p
  where p.organization_id=p_organization_id and p.id=p_payment_id;
  select t.property_id into strict v_property_id from public.tenancies t
  where t.organization_id=p_organization_id and t.id=v_payment.tenancy_id;
  v_unapplied := private.payment_unapplied_minor(p_organization_id,p_payment_id);
  v_can_manage := private.has_property_access(v_property_id,'finance.manage');
  v_editable := v_can_manage
    and v_payment.payment_source='provider' and v_payment.status in ('succeeded','partially_refunded')
    and not exists(select 1 from public.payment_refunds r where r.payment_id=p_payment_id and r.status in ('pending','requested'));
  if v_editable then
    select coalesce(jsonb_agg(jsonb_build_object('chargeId',c.id,'description',c.description,'availableMinor',available.amount)
      order by c.due_date,c.id),'[]'::jsonb)
    into v_allocations
    from public.charges c
    cross join lateral (
      select c.amount_minor-coalesce((select sum(a.amount_minor) from public.payment_allocations a
        where a.charge_id=c.id and a.reversed_at is null),0)-private.reserved_rent_minor(p_organization_id,c.id) as amount
    ) available
    where v_unapplied>0 and c.organization_id=p_organization_id and c.tenancy_id=v_payment.tenancy_id
      and c.accounting_book_id=v_payment.accounting_book_id and c.receivable_account_id=v_payment.receivable_account_id
      and c.currency_code=v_payment.currency_code and c.status in ('open','partially_paid')
      and lower(c.charge_type) not in ('security_deposit','deposit') and available.amount>0;
    select coalesce(jsonb_agg(jsonb_build_object('journalId',j.id,'amountMinor',j.metadata->'amountMinor',
      'postedAt',j.posted_at,'reason',j.metadata->>'reason') order by j.posted_at desc,j.id desc),'[]'::jsonb)
    into v_applications
    from public.journal_transactions j
    where j.organization_id=p_organization_id and j.unapplied_payment_id=p_payment_id
      and j.transaction_type='payment_unapplied_application'
      and (j.metadata->>'amountMinor')::bigint=(
        select sum(a.amount_minor)
        from public.payment_allocations a join public.charges c on c.organization_id=a.organization_id and c.id=a.charge_id
        where a.organization_id=p_organization_id and a.payment_id=p_payment_id and a.cash_application_journal_id=j.id
          and a.reversed_at is null and c.status in ('open','partially_paid','paid')
      );
  end if;
  if v_can_manage and v_payment.payment_source<>'provider' and jsonb_array_length(v_detail->'corrections')>0 then
    select jsonb_agg(case when a.id is null then item.value
      else item.value||jsonb_build_object('referenceChange',jsonb_build_object(
        'before',a.before_data->'externalReference','after',a.after_data->'externalReference'
      )) end order by item.ordinality)
    into v_corrections
    from jsonb_array_elements(v_detail->'corrections') with ordinality as item(value,ordinality)
    left join audit.audit_events a on a.id=(item.value->>'correctionId')::uuid
      and a.organization_id=p_organization_id and a.resource_type='payment' and a.resource_id=p_payment_id
      and a.action_code='payment.corrected' and a.after_data->>'correctionType'='metadata_correction'
      and a.after_data->'version'=item.value->'version'
      and jsonb_typeof(a.before_data->'externalReference') in ('string','null')
      and jsonb_typeof(a.after_data->'externalReference') in ('string','null')
      and a.before_data->'externalReference' is distinct from a.after_data->'externalReference';
    v_detail := jsonb_set(v_detail,'{corrections}',v_corrections);
  end if;
  return v_detail||jsonb_build_object('unappliedMinor',v_unapplied,'unappliedTargets',v_allocations,
    'reversibleCashApplications',v_applications,
    'propertyTimeZone',(select p.time_zone from public.properties p where p.organization_id=p_organization_id and p.id=v_property_id));
end;
$$;

commit;
