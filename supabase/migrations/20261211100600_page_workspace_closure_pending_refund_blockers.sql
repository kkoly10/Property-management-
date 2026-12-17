begin;

create index payment_refunds_closure_pending_page_idx
  on public.payment_refunds(organization_id,requested_at desc,id desc)
  where status in ('requested','pending');

create function private.workspace_pending_payment_refunds(p_organization_id uuid)
returns table (refund_id uuid,payment_id uuid,status text,requested_at timestamptz)
language sql stable set search_path='' as $$
  select r.id,r.payment_id,r.status,r.requested_at
  from public.payment_refunds r
  where r.organization_id=p_organization_id
    and r.status in ('requested','pending')
$$;
revoke all on function private.workspace_pending_payment_refunds(uuid) from public,anon,authenticated,service_role;

-- Preserve the aggregate's API and scope while sharing its exact pending predicate.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_prior constant text:=$source$'pendingRefunds',(select count(*) from public.payment_refunds r where r.organization_id=p_organization_id
        and r.status in ('requested','pending'))$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Refund readiness calculation does not match the canonical predicate';
  end if;
  execute replace(v_definition,v_prior,
    $source$'pendingRefunds',(select count(*) from private.workspace_pending_payment_refunds(p_organization_id))$source$);
end;
$migration$;

create function public.get_workspace_closure_pending_refund_blockers(
  p_organization_id uuid,p_after_refund_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_page jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_CLOSURE_REFUND_PAGE';
  end if;

  with scoped as materialized (
    select r.*,p.public_reference
    from private.workspace_pending_payment_refunds(p_organization_id) r
    join public.payments p on p.organization_id=p_organization_id and p.id=r.payment_id
    join public.tenancies t on t.organization_id=p.organization_id and t.id=p.tenancy_id
    where private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage')
  ), anchor as materialized (
    select r.requested_at,r.refund_id from scoped r where r.refund_id=p_after_refund_id
  ), candidates as materialized (
    select r.* from scoped r
    where p_after_refund_id is null or exists (
      select 1 from anchor a where (r.requested_at,r.refund_id)<(a.requested_at,a.refund_id)
    )
    order by r.requested_at desc,r.refund_id desc limit p_limit+1
  ), page as materialized (
    select * from candidates order by requested_at desc,refund_id desc limit p_limit
  )
  select jsonb_build_object('organizationId',p_organization_id,'total',(select count(*) from scoped),
    'items',coalesce((select jsonb_agg(jsonb_build_object('refundId',refund_id,'paymentId',payment_id,
      'paymentReference',public_reference,'status',status,'requestedAt',requested_at) order by requested_at desc,refund_id desc) from page),'[]'::jsonb),
    'nextId',case when (select count(*) from candidates)>p_limit
      then (select refund_id from page order by requested_at,refund_id limit 1) end)
  into v_page
  where p_after_refund_id is null or exists(select 1 from anchor);

  if v_page is null then
    raise exception using errcode='22023',message='CLOSURE_REFUND_CURSOR_UNAVAILABLE';
  end if;
  return v_page;
end;
$$;
revoke all on function public.get_workspace_closure_pending_refund_blockers(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_closure_pending_refund_blockers(uuid,uuid,integer) to authenticated;

commit;
