begin;

create index reconciliation_exceptions_resolution_page_idx on public.reconciliation_exceptions
  (organization_id,settlement_batch_id,resolved_at desc,id desc) where status in ('resolved','waived');

create function public.get_settlement_resolution_history(p_organization_id uuid,p_settlement_id uuid,p_after_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_reference text;
  v_status public.reconciliation_status;
  v_after_at timestamptz;
begin
  if private.active_organization_id() is not null and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_SETTLEMENT_RESOLUTION_HISTORY_LIMIT';
  end if;

  select b.public_reference,b.reconciliation_status into v_reference,v_status
  from public.settlement_batches b
  where b.organization_id=p_organization_id and b.id=p_settlement_id
    and private.has_unscoped_org_permission(b.organization_id,'finance.manage');
  if not found then return null; end if;

  if p_after_id is not null then
    select e.resolved_at into v_after_at from public.reconciliation_exceptions e
    where e.organization_id=p_organization_id and e.settlement_batch_id=p_settlement_id and e.id=p_after_id
      and e.status in ('resolved','waived');
    if not found then
      raise exception using errcode='22023',message='INVALID_SETTLEMENT_RESOLUTION_HISTORY_CURSOR';
    end if;
  end if;

  return (
    with matching as materialized (
      select e.id,e.exception_type,e.status,e.expected_minor,e.actual_minor,e.currency_code,e.resolved_at
      from public.reconciliation_exceptions e
      where e.organization_id=p_organization_id and e.settlement_batch_id=p_settlement_id and e.status in ('resolved','waived')
        and (p_after_id is null or (e.resolved_at,e.id)<(v_after_at,p_after_id))
      order by e.resolved_at desc,e.id desc limit p_limit+1
    ), page as (
      select * from matching order by resolved_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'reference',v_reference,'reconciliationStatus',v_status,
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'exceptionId',p.id,'exceptionType',p.exception_type,'status',p.status,'expectedMinor',p.expected_minor,
        'actualMinor',p.actual_minor,'currencyCode',p.currency_code,'resolvedAt',p.resolved_at
      ) order by p.resolved_at desc,p.id desc) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit then
        (select p.id from page p order by p.resolved_at,p.id limit 1) end
    )
  );
end;
$$;

revoke all on function public.get_settlement_resolution_history(uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_settlement_resolution_history(uuid,uuid,uuid,integer) to authenticated;

-- Show the new history only for eligible settlement viewers.
do $$
declare
  definition text:=pg_get_functiondef('public.get_settlement_reconciliation_workspace()'::regprocedure);
  projection_anchor constant text:='      ''receivedAt'',b.received_at,''itemCount''';
begin
  if length(definition)-length(replace(definition,projection_anchor,''))<>length(projection_anchor) then
    raise exception 'SETTLEMENT_HISTORY_LINK_PROJECTION_CHANGED';
  end if;
  execute replace(definition,projection_anchor,$projection$      'canReadResolutionHistory',private.has_unscoped_org_permission(b.organization_id,'finance.manage'),
$projection$||projection_anchor);
end;
$$;

commit;
