-- Offset-free recipient registers across the actor's own current and retained relationships.
-- The exact delivery pins its original version, and all joins retain the table policies.
create index if not exists document_deliveries_recipient_register_idx
  on public.document_deliveries (recipient_user_id, recipient_relationship_type, delivered_at desc nulls first, id desc);

-- Bind the request check when defining the invoker function so neither private nor
-- Auth schema usage needs to be added to the recipient role.
create function private.require_recipient_document_page(
  p_relationship_type text, p_after_id uuid, p_delivery_id uuid, p_limit integer
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'RECIPIENT_DOCUMENT_SIGN_IN_REQUIRED';
  end if;
  if p_relationship_type is null or p_relationship_type not in ('resident_person', 'owner_entity')
    or p_limit is null or p_limit not between 1 and 50
    or (p_after_id is not null and p_delivery_id is not null) then
    raise exception using errcode = '22023', message = 'INVALID_RECIPIENT_DOCUMENT_PAGE';
  end if;
  return v_actor;
end;
$$;

revoke all on function private.require_recipient_document_page(text, uuid, uuid, integer) from public, anon, service_role;
grant execute on function private.require_recipient_document_page(text, uuid, uuid, integer) to authenticated;

create function public.get_recipient_document_delivery_page(
  p_relationship_type text,
  p_after_id uuid,
  p_delivery_id uuid,
  p_limit integer
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
begin atomic
  with request as materialized (
    select private.require_recipient_document_page(p_relationship_type, p_after_id, p_delivery_id, p_limit) as actor_id,
      p_limit as page_size
  ), anchor as materialized (
    select d.id, d.delivered_at
    from request r join public.document_deliveries d on d.recipient_user_id = r.actor_id
    where d.recipient_relationship_type = p_relationship_type and d.id = p_after_id
  ), matching as materialized (
    select d.id, d.organization_id, d.document_version_id, d.recipient_relationship_id,
      d.delivered_at, d.expires_at, d.status, d.signature_requested_at
    from request r join public.document_deliveries d on d.recipient_user_id = r.actor_id
    left join anchor a on true
    where d.recipient_relationship_type = p_relationship_type
      and (p_delivery_id is null or d.id = p_delivery_id)
      and (
        p_after_id is null
        or (a.id is not null and a.delivered_at is null and (d.delivered_at is not null or d.id < a.id))
        or (a.delivered_at is not null and (d.delivered_at, d.id) < (a.delivered_at, a.id))
      )
    order by d.delivered_at desc nulls first, d.id desc
    limit (select page_size + 1 from request)
  ), page as materialized (
    select m.* from matching m
    order by m.delivered_at desc nulls first, m.id desc
    limit (select page_size from request)
  )
  select jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'deliveryId', d.id,
        'organizationId', d.organization_id,
        'deliveredAt', d.delivered_at,
        'expiresAt', d.expires_at,
        'status', d.status,
        'signatureRequested', d.signature_requested_at is not null,
        'activeRelationship', exists (
          select 1 from public.user_relationships r
          where r.user_id = request.actor_id and r.organization_id = d.organization_id
            and r.relationship_type = p_relationship_type and r.relationship_id = d.recipient_relationship_id
            and r.status = 'active'
        ),
        'title', coalesce(doc.title, 'Delivered document'),
        'documentType', coalesce(doc.document_type, 'document'),
        'documentStatus', doc.status,
        'versionNumber', v.version_number,
        'sha256Hex', v.sha256_hex,
        'uploadStatus', v.upload_status,
        'acknowledgements', coalesce((
          select jsonb_agg(jsonb_build_object('type', a.acknowledgement_type, 'acknowledgedAt', a.acknowledged_at)
            order by a.acknowledged_at, a.id)
          from public.document_acknowledgements a
          where a.organization_id = d.organization_id and a.document_delivery_id = d.id and a.user_id = request.actor_id
        ), '[]'::jsonb),
        'signature', case when s.id is not null then jsonb_build_object(
          'signatureId', s.id, 'verificationCode', s.verification_code, 'signedAt', s.signed_at
        ) end
      ) order by d.delivered_at desc nulls first, d.id desc)
      from page d
      left join public.document_versions v on v.organization_id = d.organization_id and v.id = d.document_version_id
      left join public.documents doc on doc.organization_id = v.organization_id and doc.id = v.document_id
      left join public.document_signatures s on s.organization_id = d.organization_id
        and s.document_delivery_id = d.id and s.signer_user_id = request.actor_id
    ), '[]'::jsonb),
    'total', case when p_delivery_id is null and (p_after_id is null or exists (select 1 from anchor)) then (
      select count(*) from public.document_deliveries d
      where d.recipient_user_id = request.actor_id and d.recipient_relationship_type = p_relationship_type
    ) end,
    'nextId', case when (select count(*) from matching) > request.page_size then (
      select d.id from page d order by d.delivered_at asc nulls last, d.id asc limit 1
    ) end,
    'invalidCursor', p_after_id is not null and not exists (select 1 from anchor)
  ) from request;
end;

revoke execute on function public.get_recipient_document_delivery_page(text, uuid, uuid, integer) from public, anon, service_role;
grant execute on function public.get_recipient_document_delivery_page(text, uuid, uuid, integer) to authenticated;
