begin;

create index payments_closure_pending_page_idx
  on public.payments(organization_id,created_at desc,id desc)
  where status in ('created','pending');

-- A fully qualified invoker query can be inlined into both the count and the keyset read.
create function private.workspace_pending_payments(p_organization_id uuid)
returns table (payment_id uuid,tenancy_id uuid,payment_reference text,status public.payment_status,created_at timestamptz)
language sql stable as $$
  select p.id,p.tenancy_id,p.public_reference,p.status,p.created_at
  from public.payments p
  where p.organization_id=p_organization_id and p.status in ('created','pending')
$$;
revoke all on function private.workspace_pending_payments(uuid) from public,anon,authenticated,service_role;

-- Keep the aggregate organization-wide and preserve the existing API and grants.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_prior constant text:=$source$'pendingPayments',(select count(*) from public.payments p where p.organization_id=p_organization_id
        and p.status in ('created','pending'))$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Payment readiness calculation does not match the canonical predicate';
  end if;
  execute replace(v_definition,v_prior,
    $source$'pendingPayments',(select count(*) from private.workspace_pending_payments(p_organization_id))$source$);
end;
$migration$;

create function public.get_workspace_closure_pending_payment_blockers(
  p_organization_id uuid,p_after_payment_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_page jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_CLOSURE_PAYMENT_PAGE';
  end if;

  with scoped as not materialized (
    select p.*
    from private.workspace_pending_payments(p_organization_id) p
    join public.tenancies t on t.organization_id=p_organization_id and t.id=p.tenancy_id
    where private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage')
  ), anchor as materialized (
    select p.created_at from scoped p where p.payment_id=p_after_payment_id
  ), candidates as materialized (
    select p.payment_id,p.payment_reference,p.status,p.created_at from scoped p
    where p_after_payment_id is null
      or (p.created_at,p.payment_id)<((select a.created_at from anchor a),p_after_payment_id)
    order by p.created_at desc,p.payment_id desc limit p_limit+1
  ), page as materialized (
    select * from candidates order by created_at desc,payment_id desc limit p_limit
  )
  select jsonb_build_object('organizationId',p_organization_id,'total',(select count(*) from scoped),
    'items',coalesce((select jsonb_agg(jsonb_build_object('paymentId',payment_id,'paymentReference',payment_reference,
      'status',status,'createdAt',created_at) order by created_at desc,payment_id desc) from page),'[]'::jsonb),
    'nextId',case when (select count(*) from candidates)>p_limit
      then (select payment_id from page order by created_at,payment_id limit 1) end)
  into v_page
  where p_after_payment_id is null or exists(select 1 from anchor);

  if v_page is null then
    raise exception using errcode='22023',message='CLOSURE_PAYMENT_CURSOR_UNAVAILABLE';
  end if;
  return v_page;
end;
$$;
revoke all on function public.get_workspace_closure_pending_payment_blockers(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_closure_pending_payment_blockers(uuid,uuid,integer) to authenticated;

commit;
