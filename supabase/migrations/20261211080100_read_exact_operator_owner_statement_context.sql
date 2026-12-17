begin;

create function public.get_operator_owner_statement_context(
  p_organization_id uuid,p_owner_entity_id uuid,p_property_id uuid
)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_scope record;
  v_owner_payable bigint;
  v_settlement_only boolean;
begin
  if private.active_organization_id() is not null
    and private.active_organization_id() is distinct from p_organization_id then
    raise exception using errcode='42501',message='ORGANIZATION_SCOPE_DENIED';
  end if;
  perform private.enter_organization_context(p_organization_id);

  select oe.display_name as owner_name,p.name as property_name,b.id as book_id,b.functional_currency_code as currency_code,
    interest.effective_from,interest.effective_to into v_scope
  from public.properties p
  join public.organizations o on o.id=p.organization_id and o.status<>'suspended'
  join public.accounting_books b on b.organization_id=p.organization_id and b.id=p.accounting_book_id
  join public.owner_entities oe on oe.organization_id=p.organization_id and oe.id=p_owner_entity_id and oe.status='active'
  join lateral (
    select min(oi.effective_from) as effective_from,
      case when bool_or(oi.effective_to is null) then null else max(oi.effective_to) end as effective_to
    from public.ownership_interests oi
    where oi.organization_id=p.organization_id and oi.owner_entity_id=oe.id and oi.property_id=p.id
    having count(*)>0
  ) interest on true
  where p.organization_id=p_organization_id and p.id=p_property_id
    and private.has_property_access(p.id,'owner.manage') and private.has_property_access(p.id,'finance.manage')
    and (
      private.has_plan_entitlement(p_organization_id,'portal.owner.standard',true)
      or exists (
        select 1 from reporting.owner_statement_snapshots s
        where s.organization_id=p_organization_id and s.owner_entity_id=p_owner_entity_id
          and s.property_id=p_property_id and s.accounting_book_id=b.id
      )
    );
  if not found then return null; end if;

  v_owner_payable:=private.owner_payable_balance(p_organization_id,v_scope.book_id,p_owner_entity_id,p_property_id);
  v_settlement_only:=not private.has_plan_entitlement(p_organization_id,'portal.owner.standard',false);

  return jsonb_build_object(
    'organizationId',p_organization_id,'ownerEntityId',p_owner_entity_id,'ownerName',v_scope.owner_name,
    'propertyId',p_property_id,'propertyName',v_scope.property_name,'accountingBookId',v_scope.book_id,'currencyCode',v_scope.currency_code,
    'effectiveFrom',v_scope.effective_from,'effectiveTo',v_scope.effective_to,'ownerPayableMinor',v_owner_payable,
    'settlementOnly',v_settlement_only,'settlementVerificationRequired',v_settlement_only and coalesce(auth.jwt()->>'aal','aal1')<>'aal2',
    'latestStatement',(
      select jsonb_build_object('statementSnapshotId',s.id,'statementSeriesId',s.statement_series_id,'periodStart',s.period_start,
        'periodEnd',s.period_end,'versionNumber',s.version_number,'netOwnerPositionMinor',s.net_owner_position_minor,
        'remittedMinor',paid.amount_minor,'availableToRemitMinor',least(greatest(s.net_owner_position_minor-paid.amount_minor,0),
          greatest(v_owner_payable,0)),'finalizedAt',s.finalized_at)
      from (
        select * from reporting.owner_statement_snapshots s
        where s.organization_id=p_organization_id and s.owner_entity_id=p_owner_entity_id and s.property_id=p_property_id
          and s.accounting_book_id=v_scope.book_id
        order by s.period_end desc,s.version_number desc limit 1
      ) s
      cross join lateral (
        select coalesce(sum(r.amount_minor),0)::bigint as amount_minor
        from public.owner_remittance_records r
        join reporting.owner_statement_snapshots linked on linked.organization_id=r.organization_id and linked.id=r.statement_snapshot_id
        where r.organization_id=p_organization_id and r.owner_entity_id=p_owner_entity_id and r.property_id=p_property_id
          and r.accounting_book_id=v_scope.book_id and linked.statement_series_id=s.statement_series_id
          and linked.owner_entity_id=p_owner_entity_id and linked.property_id=p_property_id and linked.accounting_book_id=v_scope.book_id
      ) paid
    ),
    'evidenceDocuments',coalesce((
      select jsonb_agg(jsonb_build_object('documentId',d.id,'title',d.title,'originalFilename',latest.original_filename)
        order by d.created_at desc)
      from public.documents d
      join lateral (
        select dv.original_filename from public.document_versions dv
        where dv.organization_id=d.organization_id and dv.document_id=d.id and dv.upload_status='clean'
        order by dv.version_number desc limit 1
      ) latest on true
      where d.organization_id=p_organization_id and d.property_id=p_property_id
        and d.document_type='owner_remittance_evidence' and d.status='active'
    ),'[]'::jsonb),
    'remittances',coalesce(public.get_operator_owner_remittance_history(
      p_organization_id,p_owner_entity_id,p_property_id,null,null,5)->'items','[]'::jsonb)
  );
end;
$$;

revoke all on function public.get_operator_owner_statement_context(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_operator_owner_statement_context(uuid,uuid,uuid) to authenticated;

commit;
