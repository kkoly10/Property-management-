begin;

create index document_deliveries_closure_pending_signature_idx
  on public.document_deliveries(organization_id,signature_requested_at desc,id desc)
  where signature_requested_at is not null and status in ('queued','sent','delivered');

create function private.workspace_pending_document_signatures(p_organization_id uuid,p_checked_at timestamptz)
returns table (delivery_id uuid,document_version_id uuid,status text,requested_at timestamptz,expires_at timestamptz)
language sql stable set search_path='' as $$
  select d.id,d.document_version_id,d.status,d.signature_requested_at,d.expires_at
  from public.document_deliveries d
  where d.organization_id=p_organization_id and d.signature_requested_at is not null
    and d.status in ('queued','sent','delivered') and (d.expires_at is null or d.expires_at>p_checked_at)
    and not exists (select 1 from public.document_signatures s where s.organization_id=p_organization_id
      and s.document_delivery_id=d.id and s.signer_user_id=d.recipient_user_id)
    and not exists (select 1 from public.document_acknowledgements a where a.organization_id=p_organization_id
      and a.document_delivery_id=d.id and a.user_id=d.recipient_user_id and a.acknowledgement_type='declined')
$$;
revoke all on function private.workspace_pending_document_signatures(uuid,timestamptz) from public,anon,authenticated,service_role;

-- Keep all original blockers in the workspace-wide count and in the pause decision.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_prior constant text:=$source$'pendingDocumentSignatures',(select count(*) from public.document_deliveries d
        where d.organization_id=p_organization_id and d.signature_requested_at is not null
          and d.status in ('queued','sent','delivered') and (d.expires_at is null or d.expires_at>v_checked_at)
          and not exists (select 1 from public.document_signatures s where s.organization_id=p_organization_id
            and s.document_delivery_id=d.id and s.signer_user_id=d.recipient_user_id)
          and not exists (select 1 from public.document_acknowledgements a where a.organization_id=p_organization_id
            and a.document_delivery_id=d.id and a.user_id=d.recipient_user_id and a.acknowledgement_type='declined'))$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Signature readiness calculation does not match the canonical predicate';
  end if;
  execute replace(v_definition,v_prior,
    $source$'pendingDocumentSignatures',(select count(*) from private.workspace_pending_document_signatures(p_organization_id,v_checked_at))$source$);
end;
$migration$;

create function public.get_workspace_closure_pending_signature_blockers(
  p_organization_id uuid,p_after_delivery_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_page jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_CLOSURE_SIGNATURE_PAGE';
  end if;

  with pending as materialized (
    select * from private.workspace_pending_document_signatures(p_organization_id,statement_timestamp())
  ), scoped as materialized (
    select p.delivery_id,p.status,p.requested_at,p.expires_at,d.id as document_id,d.title,v.version_number
    from pending p
    join public.document_versions v on v.organization_id=p_organization_id and v.id=p.document_version_id
    join public.documents d on d.organization_id=v.organization_id and d.id=v.document_id
    where d.document_type<>'rental_listing_photo'
      and ((d.property_id is not null and private.has_property_access(d.property_id,'documents.manage'))
        or (d.property_id is null and private.has_unscoped_org_permission(p_organization_id,'documents.manage')))
  ), anchor as materialized (
    select s.requested_at from scoped s where s.delivery_id=p_after_delivery_id
  ), candidates as materialized (
    select s.* from scoped s
    where p_after_delivery_id is null
      or (s.requested_at,s.delivery_id)<((select a.requested_at from anchor a),p_after_delivery_id)
    order by s.requested_at desc,s.delivery_id desc limit p_limit+1
  ), page as (
    select * from candidates order by requested_at desc,delivery_id desc limit p_limit
  )
  select jsonb_build_object(
    'organizationId',p_organization_id,
    'total',(select count(*) from scoped),
    'unavailableCount',(select count(*) from pending)-(select count(*) from scoped),
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'deliveryId',delivery_id,'documentId',document_id,'documentTitle',title,'versionNumber',version_number,
      'status',status,'requestedAt',requested_at,'expiresAt',expires_at) order by requested_at desc,delivery_id desc) from page),'[]'::jsonb),
    'nextId',case when (select count(*) from candidates)>p_limit
      then (select delivery_id from page order by requested_at,delivery_id limit 1) end)
  into v_page
  where p_after_delivery_id is null or exists(select 1 from anchor);

  if v_page is null then
    raise exception using errcode='22023',message='CLOSURE_SIGNATURE_CURSOR_UNAVAILABLE';
  end if;
  return v_page;
end;
$$;
revoke all on function public.get_workspace_closure_pending_signature_blockers(uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_closure_pending_signature_blockers(uuid,uuid,integer) to authenticated;

commit;
