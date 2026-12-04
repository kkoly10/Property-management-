begin;

-- Retain settlement of a posted owner liability after the workspace loses its
-- owner feature. The original command still owns evidence, ledgers and replay.
do $$
declare
  definition text:=pg_get_functiondef('public.record_owner_remittance(uuid,uuid,uuid,uuid,bigint,character,date,text,uuid,text)'::regprocedure);
  declarations constant text:='  v_response jsonb;';
  prior_policy constant text:=$prior$
  if not private.has_plan_entitlement(p_organization_id,'portal.owner.standard',false) then
    raise exception using errcode='42501',message='OWNER_REMITTANCE_PLAN_UNAVAILABLE';
  end if;$prior$;
  legacy_lock constant text:=$lock$  perform 1
  from public.accounting_books b
  where b.id=v_book.id
    and b.organization_id=p_organization_id
  for update;

$lock$;
  statement_check constant text:='  if p_statement_snapshot_id is not null then';
begin
  if strpos(definition,declarations)=0 or strpos(definition,prior_policy)=0
    or strpos(definition,legacy_lock)=0 or strpos(definition,statement_check)=0 then
    raise exception 'OWNER_REMITTANCE_SETTLEMENT_FUNCTION_CHANGED';
  end if;
  definition:=replace(definition,declarations,declarations||chr(10)||'  v_settlement_only boolean;');
  definition:=replace(definition,prior_policy,$policy$
  v_settlement_only:=not private.has_plan_entitlement(p_organization_id,'portal.owner.standard',false);
  if v_settlement_only then
    if not exists (select 1 from public.organizations o where o.id=p_organization_id and o.status<>'suspended') then
      raise exception using errcode='42501',message='OWNER_REMITTANCE_PLAN_UNAVAILABLE';
    end if;
    if coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then
      raise exception using errcode='42501',message='OWNER_REMITTANCE_MFA_REQUIRED';
    end if;
  end if;$policy$);
  definition:=replace(definition,legacy_lock,'');
  definition:=replace(definition,statement_check,$gate$  if v_settlement_only then
    if p_statement_snapshot_id is null then
      raise exception using errcode='42501',message='OWNER_REMITTANCE_PLAN_UNAVAILABLE';
    end if;
    if v_external_reference is null then
      raise exception using errcode='22023',message='OWNER_REMITTANCE_REFERENCE_REQUIRED';
    end if;
  end if;

  -- Validate the current statement and available payable while holding its book.
  -- Updating the book gives older snapshots a physical version to serialize on.
  update public.accounting_books b set updated_at=clock_timestamp()
  where b.id=v_book.id and b.organization_id=p_organization_id returning b.* into v_book;
  if not found or v_book.functional_currency_code<>p_currency_code then
    raise exception using errcode='23514',message='CURRENCY_MISMATCH';
  end if;

$gate$||statement_check);
  execute definition;
end;
$$;

-- Statement corrections use the same write boundary as recorded remittances.
do $$
declare
  definition text:=pg_get_functiondef('public.finalize_owner_statement(uuid,uuid,uuid,uuid,date,date,text,text,text)'::regprocedure);
  legacy_lock constant text:=$lock$  perform 1
  from public.accounting_books b
  where b.id=p_accounting_book_id
    and b.organization_id=p_organization_id
  for update;$lock$;
begin
  if strpos(definition,legacy_lock)=0 then raise exception 'OWNER_STATEMENT_BOOK_LOCK_CHANGED'; end if;
  execute replace(definition,legacy_lock,$lock$  update public.accounting_books b set updated_at=clock_timestamp()
  where b.id=p_accounting_book_id and b.organization_id=p_organization_id;$lock$);
end;
$$;

-- Keep the existing operator workspace projection and add a historical path for
-- exact owner/property/book combinations with an immutable statement.
do $$
declare
  definition text:=pg_get_functiondef('public.get_operator_owner_statement_workspace()'::regprocedure);
  entitlement constant text:='      and private.has_plan_entitlement(oi.organization_id,''portal.owner.standard'',true)';
  label constant text:='      ''ownerPayableMinor'',private.owner_payable_balance(';
begin
  if strpos(definition,entitlement)=0 or strpos(definition,label)=0 then
    raise exception 'OWNER_SETTLEMENT_WORKSPACE_PROJECTION_CHANGED';
  end if;
  definition:=replace(definition,entitlement,$access$      and (
        private.has_plan_entitlement(oi.organization_id,'portal.owner.standard',true)
        or exists (
          select 1 from reporting.owner_statement_snapshots snapshot
          join public.organizations o on o.id=snapshot.organization_id and o.status<>'suspended'
          where snapshot.organization_id=oi.organization_id and snapshot.owner_entity_id=oi.owner_entity_id
            and snapshot.property_id=oi.property_id and snapshot.accounting_book_id=p.accounting_book_id
        )
      )$access$);
  definition:=replace(definition,label,$projection$      'settlementOnly',not private.has_plan_entitlement(e.organization_id,'portal.owner.standard',false),
      'settlementVerificationRequired',not private.has_plan_entitlement(e.organization_id,'portal.owner.standard',false)
        and coalesce(auth.jwt()->>'aal','aal1')<>'aal2',
$projection$||label);
  execute definition;
end;
$$;

do $$
declare
  definition text:=pg_get_functiondef('public.get_owner_statement_detail(uuid)'::regprocedure);
  entitlement constant text:='    and private.has_plan_entitlement(s.organization_id,''portal.owner.standard'',true);';
begin
  if strpos(definition,entitlement)=0 then raise exception 'OWNER_STATEMENT_DETAIL_SCOPE_CHANGED'; end if;
  execute replace(definition,entitlement,$access$    and (
      private.has_plan_entitlement(s.organization_id,'portal.owner.standard',true)
      or (
        private.has_property_access(s.property_id,'owner.manage')
        and private.has_property_access(s.property_id,'finance.manage')
        and exists (select 1 from public.organizations o where o.id=s.organization_id and o.status<>'suspended')
      )
    );$access$);
end;
$$;

commit;
