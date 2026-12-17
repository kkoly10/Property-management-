begin;

create function public.get_owner_portal_statement_history(p_after_snapshot_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_cursor_period_end date;
  v_cursor_finalized_at timestamptz;
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_OWNER_PORTAL_STATEMENT_LIMIT';
  end if;
  if p_after_snapshot_id is not null then
    select s.period_end,s.finalized_at into v_cursor_period_end,v_cursor_finalized_at
    from reporting.owner_statement_snapshots s
    where s.id=p_after_snapshot_id
      and private.is_owner_entity(s.owner_entity_id)
      and private.has_plan_entitlement(s.organization_id,'portal.owner.standard',true);
    if not found then
      raise exception using errcode='22023',message='INVALID_OWNER_PORTAL_STATEMENT_CURSOR';
    end if;
  end if;

  return (
    with owner_scopes as materialized (
      select r.organization_id,r.relationship_id as owner_entity_id
      from public.user_relationships r
      where r.user_id=v_actor and r.relationship_type='owner_entity' and r.status='active'
        and private.is_owner_entity(r.relationship_id)
        and private.has_plan_entitlement(r.organization_id,'portal.owner.standard',true)
    ), matching as materialized (
      select s.id,s.period_start,s.period_end,s.finalized_at,s.version_number,s.currency_code,s.net_owner_position_minor,
        s.snapshot_data->>'ownerName' as owner_name,s.snapshot_data->>'propertyName' as property_name
      from owner_scopes scope
      join reporting.owner_statement_snapshots s on s.organization_id=scope.organization_id and s.owner_entity_id=scope.owner_entity_id
      where p_after_snapshot_id is null
        or (s.period_end,s.finalized_at,s.id)<(v_cursor_period_end,v_cursor_finalized_at,p_after_snapshot_id)
      order by s.period_end desc,s.finalized_at desc,s.id desc limit p_limit+1
    ), page as materialized (
      select * from matching order by period_end desc,finalized_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'statementSnapshotId',p.id,'ownerName',p.owner_name,'propertyName',p.property_name,
        'periodStart',p.period_start,'periodEnd',p.period_end,'finalizedAt',p.finalized_at,'versionNumber',p.version_number,
        'currencyCode',p.currency_code,'netOwnerPositionMinor',p.net_owner_position_minor
      ) order by p.period_end desc,p.finalized_at desc,p.id desc) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select p.id from page p order by p.period_end,p.finalized_at,p.id limit 1) end
    )
  );
end;
$$;

revoke all on function public.get_owner_portal_statement_history(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_owner_portal_statement_history(uuid,integer) to authenticated;

commit;
