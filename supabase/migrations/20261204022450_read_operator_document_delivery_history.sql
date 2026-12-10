begin;

create function public.get_operator_document_delivery_history(
  p_organization_id uuid,p_document_id uuid,p_after_id uuid,p_delivery_id uuid,p_limit integer
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_after_created_at timestamptz;
begin
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 or (p_delivery_id is not null and p_after_id is not null) then
    raise exception using errcode='22023',message='INVALID_DOCUMENT_DELIVERY_PAGE';
  end if;

  perform 1 from public.documents d
  where d.organization_id=p_organization_id and d.id=p_document_id and d.document_type<>'rental_listing_photo'
    and ((d.property_id is not null and private.has_property_access(d.property_id,'documents.manage'))
      or (d.property_id is null and private.has_unscoped_org_permission(p_organization_id,'documents.manage')));
  if not found then return null; end if;

  if p_after_id is not null then
    select d.created_at into v_after_created_at
    from public.document_deliveries d
    join public.document_versions v on v.organization_id=d.organization_id and v.id=d.document_version_id
    where d.organization_id=p_organization_id and v.document_id=p_document_id and d.id=p_after_id;
    if not found then raise exception using errcode='22023',message='INVALID_DOCUMENT_DELIVERY_CURSOR'; end if;
  end if;

  return (
    with target as (
      select d.id,d.title from public.documents d
      where d.organization_id=p_organization_id and d.id=p_document_id and d.document_type<>'rental_listing_photo'
        and ((d.property_id is not null and private.has_property_access(d.property_id,'documents.manage'))
          or (d.property_id is null and private.has_unscoped_org_permission(p_organization_id,'documents.manage')))
    ), scoped as not materialized (
      select d.id,d.delivery_channel,d.status,d.recipient_relationship_type,d.recipient_user_id,d.created_at,d.delivered_at,v.version_number
      from public.document_deliveries d
      join public.document_versions v on v.organization_id=d.organization_id and v.id=d.document_version_id
      join target t on t.id=v.document_id
      where d.organization_id=p_organization_id
    ), matching as (
      select * from scoped s
      where (p_after_id is null or (s.created_at,s.id)<(v_after_created_at,p_after_id))
        and (p_delivery_id is null or s.id=p_delivery_id)
      order by s.created_at desc,s.id desc
      limit p_limit+1
    ), page as (
      select * from matching order by created_at desc,id desc limit p_limit
    ), projected as (
      select p.id,p.created_at,jsonb_build_object(
        'deliveryId',p.id,'versionNumber',p.version_number,'channel',p.delivery_channel,
        'documentStatus',p.status,'recipientKind',case p.recipient_relationship_type
          when 'resident_person' then 'resident' when 'owner_entity' then 'owner' end,
        'createdAt',p.created_at,'documentDeliveredAt',p.delivered_at,
        'emailStatus',case
          when p.delivery_channel='portal' then null
          when j.status='sent' then case when receipt.status in ('delivered','delayed','bounced') then receipt.status else 'accepted' end
          when j.status='failed' or (j.status='queued' and j.attempts>0) then 'retrying'
          when j.status in ('queued','processing','canceled') then j.status
          when j.status='dead_letter' then 'failed'
          else 'unavailable' end,
        'emailStatusAt',case when j.status='sent' then receipt.occurred_at end
      ) as item
      from page p
      left join private.notification_jobs j on p.delivery_channel in ('email','secure_link')
        and j.channel='email' and j.idempotency_key='document-delivery:'||p.id::text
        and j.organization_id=p_organization_id and j.template_code='document_delivered'
        and j.recipient_user_id is not distinct from p.recipient_user_id
        and j.payload->>'documentDeliveryId'=p.id::text
      left join lateral private.get_notification_delivery_state(j.id) receipt on j.status='sent'
    )
    select case when p_delivery_id is not null and not exists (select 1 from projected) then null
      else jsonb_build_object('documentTitle',t.title,
        'total',case when p_delivery_id is null then (select count(*) from scoped) end,
        'items',coalesce((select jsonb_agg(item order by created_at desc,id desc) from projected),'[]'::jsonb),
        'nextId',case when (select count(*) from matching)>p_limit then (select id from page order by created_at,id limit 1) end
      ) end from target t
  );
end;
$$;
revoke all on function public.get_operator_document_delivery_history(uuid,uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_document_delivery_history(uuid,uuid,uuid,uuid,integer) to authenticated;

commit;
