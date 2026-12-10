begin;

create index owner_remittances_exact_history_idx on public.owner_remittance_records(
  organization_id,owner_entity_id,property_id,accounting_book_id,paid_on desc,recorded_at desc,id desc
);

create function public.get_operator_owner_remittance_history(
  p_organization_id uuid,p_owner_entity_id uuid,p_property_id uuid,p_after_id uuid,p_receipt_id uuid,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_book_id uuid;
  v_owner_name text;
  v_property_name text;
  v_after_paid_on date;
  v_after_recorded_at timestamptz;
  v_cursor_available boolean:=true;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023',message='INVALID_OWNER_REMITTANCE_HISTORY_LIMIT';
  end if;

  select p.accounting_book_id,oe.display_name,p.name into v_book_id,v_owner_name,v_property_name
  from public.properties p
  join public.accounting_books b on b.organization_id=p.organization_id and b.id=p.accounting_book_id
  join public.owner_entities oe on oe.organization_id=p.organization_id and oe.id=p_owner_entity_id and oe.status='active'
  where p.organization_id=p_organization_id and p.id=p_property_id
    and private.has_property_access(p.id,'owner.manage') and private.has_property_access(p.id,'finance.manage')
    and exists (
      select 1 from public.ownership_interests i
      where i.organization_id=p_organization_id and i.property_id=p_property_id and i.owner_entity_id=p_owner_entity_id
    )
    and (
      private.has_plan_entitlement(p_organization_id,'portal.owner.standard',true)
      or exists (
        select 1 from reporting.owner_statement_snapshots s
        join public.organizations o on o.id=s.organization_id and o.status<>'suspended'
        where s.organization_id=p_organization_id and s.owner_entity_id=p_owner_entity_id
          and s.property_id=p_property_id and s.accounting_book_id=p.accounting_book_id
      )
    );
  if not found then return null; end if;

  if p_after_id is not null then
    select r.paid_on,r.recorded_at into v_after_paid_on,v_after_recorded_at
    from public.owner_remittance_records r
    where r.id=p_after_id and r.organization_id=p_organization_id and r.owner_entity_id=p_owner_entity_id
      and r.property_id=p_property_id and r.accounting_book_id=v_book_id;
    v_cursor_available:=found;
  end if;

  -- Receipt recovery has an independent exact lookup. The cursor only decides whether the
  -- operator can return to the originating list page.
  return (
    with matching as materialized (
      select r.* from public.owner_remittance_records r
      where p_receipt_id is not null and r.id=p_receipt_id
        and r.organization_id=p_organization_id and r.owner_entity_id=p_owner_entity_id
        and r.property_id=p_property_id and r.accounting_book_id=v_book_id
      union all
      (
        select r.* from public.owner_remittance_records r
        where p_receipt_id is null and v_cursor_available
          and r.organization_id=p_organization_id and r.owner_entity_id=p_owner_entity_id
          and r.property_id=p_property_id and r.accounting_book_id=v_book_id
          and (p_after_id is null or (r.paid_on,r.recorded_at,r.id)<(v_after_paid_on,v_after_recorded_at,p_after_id))
        order by r.paid_on desc,r.recorded_at desc,r.id desc limit p_limit+1
      )
    ), page as (
      select * from matching order by paid_on desc,recorded_at desc,id desc limit p_limit
    )
    select jsonb_build_object(
      'ownerName',v_owner_name,'propertyName',v_property_name,'cursorAvailable',v_cursor_available,
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'remittanceId',p.id,'publicReference',p.public_reference,'statementSnapshotId',p.statement_snapshot_id,
        'amountMinor',p.amount_minor,'currencyCode',p.currency_code,'paidOn',p.paid_on,'recordedAt',p.recorded_at,
        'externalReference',p.external_reference
      ) order by p.paid_on desc,p.recorded_at desc,p.id desc) from page p),'[]'::jsonb),
      'nextId',case when (select count(*) from matching)>p_limit then
        (select p.id from page p order by p.paid_on,p.recorded_at,p.id limit 1) end
    )
  );
end;
$$;

revoke all on function public.get_operator_owner_remittance_history(uuid,uuid,uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_owner_remittance_history(uuid,uuid,uuid,uuid,uuid,integer) to authenticated;

commit;
