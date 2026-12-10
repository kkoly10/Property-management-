begin;

create index owner_remittances_portal_history_idx on public.owner_remittance_records
  (organization_id,owner_entity_id,paid_on desc,recorded_at desc,id desc);

create function public.get_owner_portal_remittance_history(p_after_remittance_id uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=auth.uid();
  v_cursor_paid_on date;
  v_cursor_recorded_at timestamptz;
begin
  if v_actor is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_OWNER_PORTAL_REMITTANCE_LIMIT';
  end if;
  if p_after_remittance_id is not null then
    select r.paid_on,r.recorded_at into v_cursor_paid_on,v_cursor_recorded_at
    from public.owner_remittance_records r
    where r.id=p_after_remittance_id
      and private.is_owner_entity(r.owner_entity_id)
      and private.has_plan_entitlement(r.organization_id,'portal.owner.standard',true);
    if not found then
      raise exception using errcode='22023',message='INVALID_OWNER_PORTAL_REMITTANCE_CURSOR';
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
      select candidate.*
      from owner_scopes scope
      cross join lateral (
        select r.id,r.organization_id,r.property_id,r.public_reference,r.statement_snapshot_id,
          r.amount_minor,r.currency_code,r.paid_on,r.external_reference,r.recorded_at
        from public.owner_remittance_records r
        where r.organization_id=scope.organization_id and r.owner_entity_id=scope.owner_entity_id
          and (p_after_remittance_id is null
            or (r.paid_on,r.recorded_at,r.id)<(v_cursor_paid_on,v_cursor_recorded_at,p_after_remittance_id))
        order by r.paid_on desc,r.recorded_at desc,r.id desc limit p_limit+1
      ) candidate
      order by candidate.paid_on desc,candidate.recorded_at desc,candidate.id desc limit p_limit+1
    ), page as materialized (
      select m.*,p.name as property_name
      from matching m join public.properties p on p.organization_id=m.organization_id and p.id=m.property_id
      order by m.paid_on desc,m.recorded_at desc,m.id desc limit p_limit
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'remittanceId',p.id,'publicReference',p.public_reference,'statementSnapshotId',p.statement_snapshot_id,
        'propertyName',p.property_name,'amountMinor',p.amount_minor,'currencyCode',p.currency_code,
        'paidOn',p.paid_on,'externalReference',p.external_reference,'recordedAt',p.recorded_at
      ) order by p.paid_on desc,p.recorded_at desc,p.id desc) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit
        then (select p.id from page p order by p.paid_on,p.recorded_at,p.id limit 1) end
    )
  );
end;
$$;

revoke all on function public.get_owner_portal_remittance_history(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.get_owner_portal_remittance_history(uuid,integer) to authenticated;

commit;
