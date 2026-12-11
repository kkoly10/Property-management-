begin;

create index payments_operator_register_order_idx on public.payments
  (organization_id, received_at desc nulls first, id desc);

create function public.get_operator_payment_register(
  p_organization_id uuid,
  p_reference text,
  p_after_id uuid,
  p_after_date text,
  p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_reference text := lower(btrim(coalesce(p_reference,'')));
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 or char_length(v_reference)>160
    or ((p_after_id is null) <> (p_after_date is null)) or char_length(p_after_date)>48 then
    raise exception using errcode='22023',message='INVALID_PAYMENT_REGISTER_REQUEST';
  end if;

  return (
    with allowed_properties as materialized (
      select p.id from public.properties p where p.organization_id=p_organization_id
        and (private.has_property_access(p.id,'finance.read') or private.has_property_access(p.id,'finance.manage'))
    ), scoped as not materialized (
      select pay.*,t.property_id,t.unit_id,t.household_id
      from public.payments pay
      join public.tenancies t on t.id=pay.tenancy_id and t.organization_id=pay.organization_id
      join allowed_properties p on p.id=t.property_id
      where pay.organization_id=p_organization_id
    ), counts as (
      select count(*) filter (where status in ('succeeded','partially_refunded','refunded')) as collected,
        count(*) filter (where status in ('pending','created','failed','returned') or case
          when status in ('succeeded','partially_refunded') and payment_source='provider'
            and journal_transaction_id is not null then private.payment_unapplied_minor(organization_id,id)>0
          else false end) as review
      from scoped
    ), matching as not materialized (
      select * from scoped
      where v_reference='' or lower(public_reference)=v_reference or lower(manual_external_reference)=v_reference
    ), cursor_row as (
      select id,received_at from matching where id=p_after_id
        and coalesce(to_jsonb(received_at)#>>'{}','unrecorded')=p_after_date
    ), valid as (
      select p_after_id is null or exists(select 1 from cursor_row) as cursor_valid
    ), preceding as (
      select count(*) as start from matching m cross join cursor_row c
      where (m.received_at is null,coalesce(m.received_at,'infinity'),m.id)
        >= (c.received_at is null,coalesce(c.received_at,'infinity'),c.id)
    ), page as materialized (
      select m.* from matching m
      where p_after_id is null or exists (
        select 1 from cursor_row c
        where (m.received_at is null,coalesce(m.received_at,'infinity'),m.id)
          < (c.received_at is null,coalesce(c.received_at,'infinity'),c.id)
      )
      order by m.received_at desc nulls first,m.id desc limit p_limit
    ), result as (
      select coalesce(jsonb_agg(jsonb_build_object(
        'paymentId',pay.id,'publicReference',pay.public_reference,'propertyName',p.name,'unitCode',u.unit_code,
        'householdName',h.display_name,'source',pay.payment_source,'amountMinor',pay.amount_minor,
        'currencyCode',pay.currency_code,'status',pay.status,'reconciliationStatus',pay.reconciliation_status,
        'receivedAt',pay.received_at,'externalReference',pay.manual_external_reference,'receiptDocumentId',pay.receipt_document_id
      ) order by pay.received_at desc nulls first,pay.id desc),'[]'::jsonb) as items
      from page pay
      join public.properties p on p.id=pay.property_id and p.organization_id=pay.organization_id
      join public.units u on u.id=pay.unit_id and u.organization_id=pay.organization_id
      join public.households h on h.id=pay.household_id and h.organization_id=pay.organization_id
    )
    select jsonb_build_object('items',items,'total',(select count(*) from matching),
      'start',start,'invalidPage',not cursor_valid,'collected',collected,'review',review)
    from result cross join counts cross join preceding cross join valid
  );
end;
$$;

revoke all on function public.get_operator_payment_register(uuid,text,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_operator_payment_register(uuid,text,uuid,text,integer) to authenticated;

commit;
