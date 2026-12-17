begin;

create or replace function public.get_owner_statement_draft(
  p_organization_id uuid,
  p_accounting_book_id uuid,
  p_owner_entity_id uuid,
  p_property_id uuid,
  p_period_start date,
  p_period_end date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_draft jsonb;
  v_finalized_version jsonb;
begin
  if (select auth.uid()) is null then
    raise exception using errcode='28000',message='AUTHENTICATION_REQUIRED';
  end if;
  if not private.has_property_access(p_property_id,'owner.manage')
     or not private.has_property_access(p_property_id,'finance.manage') then
    raise exception using errcode='42501',message='OWNER_STATEMENT_SCOPE_DENIED';
  end if;
  if not private.has_plan_entitlement(p_organization_id,'portal.owner.standard',true) then
    raise exception using errcode='42501',message='OWNER_STATEMENT_PLAN_UNAVAILABLE';
  end if;

  v_draft := private.calculate_owner_statement(
    p_organization_id,p_accounting_book_id,p_owner_entity_id,p_property_id,p_period_start,p_period_end
  )-'snapshotData';

  select jsonb_build_object('statementSnapshotId',s.id,'versionNumber',s.version_number,
    'matchesCalculation',s.sha256_hex=(v_draft->>'sha256Hex'))
  into v_finalized_version
  from reporting.owner_statement_snapshots s
  where s.organization_id=p_organization_id and s.accounting_book_id=p_accounting_book_id
    and s.owner_entity_id=p_owner_entity_id and s.property_id=p_property_id
    and s.period_start=p_period_start and s.period_end=p_period_end
  order by s.version_number desc
  limit 1;

  return v_draft||jsonb_build_object('finalizedVersion',v_finalized_version);
end;
$$;

commit;
