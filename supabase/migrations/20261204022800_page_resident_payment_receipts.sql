begin;

create index payments_resident_receipt_page_idx on public.payments(
  tenancy_id,(coalesce(received_at,created_at)) desc,id desc
) where receipt_document_id is not null and status<>'created';

create function public.get_resident_payment_receipt_page(p_after_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_after_at timestamptz;
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_RESIDENT_RECEIPT_LIMIT';
  end if;
  if p_after_id is not null then
    select coalesce(p.received_at,p.created_at) into v_after_at
    from public.payments p
    where p.id=p_after_id and p.receipt_document_id is not null and p.status<>'created'
      and private.can_access_tenancy_finances(p.tenancy_id,v_actor);
    if not found then raise exception using errcode='22023',message='INVALID_RESIDENT_RECEIPT_CURSOR'; end if;
  end if;

  return (
    with authorized_tenancies as materialized (
      select distinct t.id,t.organization_id,t.property_id,t.unit_id
      from public.user_relationships r
      join public.household_members m on m.organization_id=r.organization_id and m.person_id=r.relationship_id
      join public.tenancies t on t.organization_id=m.organization_id and t.household_id=m.household_id
      where r.user_id=v_actor and r.relationship_type='resident_person' and r.status='active'
        and private.can_access_tenancy_finances(t.id,v_actor)
    ), matching as materialized (
      select p.*,t.property_id,t.unit_id
      from authorized_tenancies t
      cross join lateral (
        select p.id,p.organization_id,p.receipt_document_id,p.public_reference,p.amount_minor,p.currency_code,
          p.status,p.received_at,coalesce(p.received_at,p.created_at) as activity_at
        from public.payments p
        where p.tenancy_id=t.id and p.organization_id=t.organization_id and p.receipt_document_id is not null
          and p.status<>'created'
          and (p_after_id is null or (coalesce(p.received_at,p.created_at),p.id)<(v_after_at,p_after_id))
        order by activity_at desc,p.id desc limit p_limit+1
      ) p
      order by p.activity_at desc,p.id desc limit p_limit+1
    ), page as (
      select * from matching order by activity_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'paymentId',p.id,'receiptDocumentId',p.receipt_document_id,'publicReference',p.public_reference,
        'propertyName',property.name,'unitCode',unit.unit_code,'amountMinor',p.amount_minor,
        'currencyCode',p.currency_code,'status',p.status,'receivedAt',p.received_at
      ) order by p.activity_at desc,p.id desc)
      from page p
      join public.properties property on property.organization_id=p.organization_id and property.id=p.property_id
      join public.units unit on unit.organization_id=p.organization_id and unit.id=p.unit_id),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select p.id from page p order by p.activity_at,p.id limit 1) end
    )
  );
end;
$$;

revoke all on function public.get_resident_payment_receipt_page(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_resident_payment_receipt_page(uuid,integer) to authenticated;

commit;
