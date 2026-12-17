begin;

create function private.workspace_unsettled_vendor_payables(p_organization_id uuid)
returns table (cost_transaction_id uuid,work_order_id uuid,property_id uuid,effective_date date)
language sql stable set search_path='' as $$
  select v.cost_transaction_id,v.work_order_id,v.property_id,v.effective_date
  from private.work_order_vendor_payables v
  where v.organization_id=p_organization_id and not exists (
    select 1 from private.vendor_payable_settlements s where s.organization_id=p_organization_id
      and s.cost_transaction_id=v.cost_transaction_id and s.reversal_transaction_id is null
  )
$$;
revoke all on function private.workspace_unsettled_vendor_payables(uuid) from public,anon,authenticated,service_role;

-- Preserve the organization-wide count, including obligations whose detail cannot be opened from this page.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_prior constant text:=$source$'openVendorPayables',(select count(*) from private.work_order_vendor_payables v
        where v.organization_id=p_organization_id and not exists(
          select 1 from private.vendor_payable_settlements s where s.organization_id=p_organization_id
            and s.cost_transaction_id=v.cost_transaction_id and s.reversal_transaction_id is null))$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Vendor payable readiness calculation does not match the canonical predicate';
  end if;
  execute replace(v_definition,v_prior,
    $source$'openVendorPayables',(select count(*) from private.workspace_unsettled_vendor_payables(p_organization_id))$source$);
end;
$migration$;

create function public.get_workspace_closure_vendor_payable_blockers(
  p_organization_id uuid,p_after_cost_transaction_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_page jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_CLOSURE_VENDOR_PAYABLE_PAGE';
  end if;

  with readable as materialized (
    select v.cost_transaction_id,v.work_order_id,v.effective_date,w.public_reference,r.id as request_id,
      private.operator_maintenance_item(r.id)->'workOrder' as projected_order
    from private.workspace_unsettled_vendor_payables(p_organization_id) v
    join public.work_orders w on w.organization_id=p_organization_id and w.id=v.work_order_id and w.property_id=v.property_id
    join public.maintenance_requests r on r.organization_id=w.organization_id and r.id=w.maintenance_request_id and r.property_id=w.property_id
    where (private.has_property_access(v.property_id,'finance.read') or private.has_property_access(v.property_id,'finance.manage'))
      and (private.has_property_access(r.property_id,'maintenance.read') or private.has_property_access(r.property_id,'maintenance.manage'))
  ), scoped as materialized (
    select r.cost_transaction_id,r.work_order_id,r.effective_date,r.public_reference,r.request_id
    from readable r
    where r.projected_order->>'workOrderId'=r.work_order_id::text
      and r.projected_order#>>'{cost,journalTransactionId}'=r.cost_transaction_id::text
  ), anchor as materialized (
    select s.cost_transaction_id,s.effective_date from scoped s where s.cost_transaction_id=p_after_cost_transaction_id
  ), candidates as materialized (
    select s.* from scoped s where p_after_cost_transaction_id is null or exists (
      select 1 from anchor a where (s.effective_date,s.cost_transaction_id)<(a.effective_date,a.cost_transaction_id)
    )
    order by s.effective_date desc,s.cost_transaction_id desc limit p_limit+1
  ), page as materialized (
    select * from candidates order by effective_date desc,cost_transaction_id desc limit p_limit
  )
  select jsonb_build_object('organizationId',p_organization_id,'total',(select count(*) from scoped),
    'items',coalesce((select jsonb_agg(jsonb_build_object('costTransactionId',cost_transaction_id,'workOrderId',work_order_id,
      'requestId',request_id,'workOrderReference',public_reference,'costDate',effective_date)
      order by effective_date desc,cost_transaction_id desc) from page),'[]'::jsonb),
    'nextId',case when (select count(*) from candidates)>p_limit
      then (select cost_transaction_id from page order by effective_date,cost_transaction_id limit 1) end)
  into v_page
  where p_after_cost_transaction_id is null or exists(select 1 from anchor);

  if v_page is null then
    raise exception using errcode='22023',message='CLOSURE_VENDOR_PAYABLE_CURSOR_UNAVAILABLE';
  end if;
  return v_page;
end;
$$;
revoke all on function public.get_workspace_closure_vendor_payable_blockers(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_closure_vendor_payable_blockers(uuid,uuid,integer) to authenticated;

commit;
