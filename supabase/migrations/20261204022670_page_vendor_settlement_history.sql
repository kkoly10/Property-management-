begin;

create index vendor_payable_history_page_idx on private.vendor_payable_settlements(
  organization_id,work_order_id,accounting_book_id,cost_transaction_id,settled_on desc,id desc
);

create function public.get_work_order_vendor_settlement_history(
  p_organization_id uuid,p_work_order_id uuid,p_after_id uuid,p_receipt_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_payable private.work_order_vendor_payables%rowtype;
  v_after_date date;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 or (p_after_id is not null and p_receipt_id is not null) then
    raise exception using errcode='22023',message='INVALID_VENDOR_SETTLEMENT_HISTORY_PAGE';
  end if;

  select * into v_payable from private.work_order_vendor_payables v
  where v.organization_id=p_organization_id and v.work_order_id=p_work_order_id
    and (private.has_property_access(v.property_id,'finance.read') or private.has_property_access(v.property_id,'finance.manage'));
  if not found then return null; end if;

  if p_after_id is not null then
    select s.settled_on into v_after_date from private.vendor_payable_settlements s
    where s.id=p_after_id and s.organization_id=p_organization_id and s.work_order_id=p_work_order_id
      and s.accounting_book_id=v_payable.accounting_book_id and s.cost_transaction_id=v_payable.cost_transaction_id
      and s.vendor_id=v_payable.vendor_id;
    if not found then raise exception using errcode='22023',message='INVALID_VENDOR_SETTLEMENT_HISTORY_CURSOR'; end if;
  end if;

  -- Corrections retain the original paid date and ID, so they do not move the page boundary.
  return (
    with matching as materialized (
      select s.id,s.settled_on,s.method,s.external_reference,s.reversal_reason
      from private.vendor_payable_settlements s
      where s.organization_id=p_organization_id and s.work_order_id=p_work_order_id
        and s.accounting_book_id=v_payable.accounting_book_id and s.cost_transaction_id=v_payable.cost_transaction_id
        and s.vendor_id=v_payable.vendor_id and (p_receipt_id is null or s.id=p_receipt_id)
        and (p_after_id is null or (s.settled_on,s.id)<(v_after_date,p_after_id))
      order by s.settled_on desc,s.id desc limit p_limit+1
    ), page as (
      select * from matching order by settled_on desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'amountMinor',v_payable.amount_minor::text,'currency',v_payable.currency_code,
      'items',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'date',p.settled_on,'method',p.method,
        'externalReference',p.external_reference,'reversalReason',p.reversal_reason) order by p.settled_on desc,p.id desc) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit then
        (select p.id from page p order by p.settled_on,p.id limit 1) end
    )
  );
end;
$$;

revoke all on function public.get_work_order_vendor_settlement_history(uuid,uuid,uuid,uuid,integer)
  from public,anon,service_role;
grant execute on function public.get_work_order_vendor_settlement_history(uuid,uuid,uuid,uuid,integer)
  to authenticated;

commit;
