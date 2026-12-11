begin;

create index payment_disputes_closure_open_page_idx
  on public.payment_disputes(organization_id,opened_at desc,id desc)
  where provider_status in ('warning_needs_response','warning_under_review','needs_response','under_review');

create function private.workspace_open_payment_disputes(p_organization_id uuid)
returns table (dispute_id uuid,payment_id uuid,status text,opened_at timestamptz)
language sql stable set search_path='' as $$
  select d.id,d.payment_id,d.provider_status,d.opened_at
  from public.payment_disputes d
  where d.organization_id=p_organization_id
    and d.provider_status in ('warning_needs_response','warning_under_review','needs_response','under_review')
$$;
revoke all on function private.workspace_open_payment_disputes(uuid) from public,anon,authenticated,service_role;

-- Preserve the aggregate's API and scope while sharing its exact open predicate.
do $migration$
declare
  v_definition text:=pg_get_functiondef('public.get_organization_closure_readiness(uuid)'::regprocedure);
  v_prior constant text:=$source$'openDisputes',(select count(*) from public.payment_disputes d where d.organization_id=p_organization_id
        and d.provider_status in ('warning_needs_response','warning_under_review','needs_response','under_review'))$source$;
begin
  if length(v_definition)-length(replace(v_definition,v_prior,''))<>length(v_prior) then
    raise exception 'Dispute readiness calculation does not match the canonical predicate';
  end if;
  execute replace(v_definition,v_prior,
    $source$'openDisputes',(select count(*) from private.workspace_open_payment_disputes(p_organization_id))$source$);
end;
$migration$;

create function public.get_workspace_closure_dispute_blockers(
  p_organization_id uuid,p_after_dispute_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_page jsonb;
begin
  perform private.require_workspace_closure_owner(p_organization_id);
  if p_limit is null or p_limit not between 1 and 25 then
    raise exception using errcode='22023',message='INVALID_CLOSURE_DISPUTE_PAGE';
  end if;

  with scoped as materialized (
    select d.*,p.public_reference
    from private.workspace_open_payment_disputes(p_organization_id) d
    join public.payments p on p.organization_id=p_organization_id and p.id=d.payment_id
    join public.tenancies t on t.organization_id=p.organization_id and t.id=p.tenancy_id
    where private.has_property_access(t.property_id,'finance.read') or private.has_property_access(t.property_id,'finance.manage')
  ), anchor as materialized (
    select d.opened_at,d.dispute_id from scoped d where d.dispute_id=p_after_dispute_id
  ), candidates as materialized (
    select d.* from scoped d
    where p_after_dispute_id is null or exists (
      select 1 from anchor a where (d.opened_at,d.dispute_id)<(a.opened_at,a.dispute_id)
    )
    order by d.opened_at desc,d.dispute_id desc limit p_limit+1
  ), page as materialized (
    select * from candidates order by opened_at desc,dispute_id desc limit p_limit
  )
  select jsonb_build_object('organizationId',p_organization_id,'total',(select count(*) from scoped),
    'items',coalesce((select jsonb_agg(jsonb_build_object('disputeId',dispute_id,'paymentId',payment_id,
      'paymentReference',public_reference,'status',status,'openedAt',opened_at) order by opened_at desc,dispute_id desc) from page),'[]'::jsonb),
    'nextId',case when (select count(*) from candidates)>p_limit
      then (select dispute_id from page order by opened_at,dispute_id limit 1) end)
  into v_page
  where p_after_dispute_id is null or exists(select 1 from anchor);

  if v_page is null then
    raise exception using errcode='22023',message='CLOSURE_DISPUTE_CURSOR_UNAVAILABLE';
  end if;
  return v_page;
end;
$$;
revoke all on function public.get_workspace_closure_dispute_blockers(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_workspace_closure_dispute_blockers(uuid,uuid,integer) to authenticated;

commit;
