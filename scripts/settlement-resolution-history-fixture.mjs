import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";

const key = () => quote(randomUUID());

export function createSettlementHistoryForeignWorkspace({ sql }, who) {
  const slug = `settlement-history-foreign-${randomUUID().slice(0, 12)}`;
  const workspace = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(${quote(who.id)},
    'Other finance scope',${quote(slug)},'property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(slug)});`));
  return workspace.organizationId;
}

export function seedSettlementResolutionHistory({ sql, command, admin, org, book, property }) {
  const account = `acct_ResolutionHistory${randomUUID().replaceAll("-", "")}`;
  const connection = sql(`insert into public.provider_connections(organization_id,operating_entity_id,provider_code,provider_account_id,
    account_configuration,dashboard_access,fees_payer,losses_collector,status,capabilities)
    select ${org},p.operating_entity_id,'stripe',${quote(account)},'standard','full','connected_account','stripe','enabled','{}'::jsonb
    from public.properties p where p.id=${property} and p.organization_id=${org} returning id;`);

  function batch(suffix) {
    return sql(`insert into public.settlement_batches(organization_id,operating_entity_id,accounting_book_id,provider_connection_id,
      public_reference,provider_settlement_id,provider_status,payout_amount_minor,gross_minor,fee_minor,net_minor,currency_code,
      automatic,provider_created_at,last_provider_event_created_at,reconciliation_status)
      select ${org},p.operating_entity_id,${book},${quote(connection)},${quote(`SET-${suffix.toUpperCase()}`)},
        ${quote(`po_Synthetic${suffix}`)},'paid',49000,50000,1000,49000,'USD',true,now(),now(),'exception'
      from public.properties p where p.id=${property} and p.organization_id=${org} returning id;`);
  }

  function open(settlement, type) {
    return sql(`insert into public.reconciliation_exceptions(organization_id,settlement_batch_id,exception_type,
      expected_minor,actual_minor,currency_code,detail)
      values(${org},${quote(settlement)},${quote(type)},49000,0,'USD','Synthetic mismatch fixture') returning id;`);
  }
  function resolve(exception, status) {
    return command(admin, `resolve_reconciliation_exception(${org},${quote(exception)},${quote(status)},'Synthetic status evidence',${key()})`);
  }
  const settlement = batch("History");
  const other = batch("Other");
  const earlier = JSON.parse(sql(`with seeded as (
    insert into public.reconciliation_exceptions(organization_id,settlement_batch_id,exception_type,status,
      expected_minor,actual_minor,currency_code,detail,detected_at,resolved_at,resolved_by,resolution_evidence)
    select ${org},${quote(settlement)},'amount_mismatch','waived',49000,idx,'USD','Synthetic historical discrepancy',
      now()-interval '3 days',now()-interval '2 days',${quote(admin.id)},'Synthetic retained evidence'
    from generate_series(1,24) idx returning id)
    select jsonb_agg(id order by id desc) from seeded;`));
  const waived = open(settlement, "amount_mismatch");
  const resolved = open(settlement, "unidentified_transfer");
  const foreign = open(other, "duplicate");
  const stillOpen = open(other, "missing_settlement");
  assert.equal(resolve(waived, "waived").batchCleared, false);
  assert.equal(resolve(resolved, "resolved").batchCleared, true);
  assert.equal(resolve(foreign, "waived").batchCleared, false);

  const state = () => sql(`select jsonb_build_object(
    'batch',(select jsonb_agg(to_jsonb(b) order by b.id) from public.settlement_batches b where b.organization_id=${org}),
    'exceptions',(select jsonb_agg(to_jsonb(e) order by e.id) from public.reconciliation_exceptions e where e.organization_id=${org}),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events o where o.organization_id=${org}));`);
  return { connection, settlement, other, earlier, waived, resolved, foreign, stillOpen, state };
}
