import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";

const key = () => quote(randomUUID());

export function seedOwnerPortalStatementHistory({ sql, actor, command, admin, org, book, property, separateProperty, owners, episode, today }) {
  const [owner, sibling] = owners;
  const ownerId = quote(owner.ownerEntityId);
  const otherSite = quote(separateProperty);
  const [first, second, tiedPeriod] = sql("select current_date-13,current_date-12,current_date-11;").split("|");
  const schedule = quote(episode.chargeScheduleId);
  sql(`update public.charge_schedules set starts_on=${quote(first)} where organization_id=${org} and id=${schedule};`);
  command(admin, `create_ownership_interest(${org},${otherSite},${ownerId},1,${quote(tiedPeriod)},null,${key()})`);
  function postDue(day) {
    sql(`update public.charge_schedules set next_run_on=${quote(day)} where organization_id=${org} and id=${schedule};`);
    const result = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(
      ${quote(day)},array[${schedule}]::uuid[],${key()});`));
    assert.equal(result.generatedCount, 1);
  }
  function finalize(from, to, entity = ownerId, reason = "null") {
    const args = [org, book, entity, property, quote(from), quote(to)].join(",");
    const draft = command(admin, `get_owner_statement_draft(${args})`);
    return command(admin, `finalize_owner_statement(${args},${quote(draft.sha256Hex)},${key()},${reason})`);
  }
  postDue(first);
  const original = finalize(first, second);
  postDue(second);
  const corrected = finalize(first, second, ownerId, quote("Include the second posted rent charge"));
  assert.equal(original.netOwnerPositionMinor, 55000);
  assert.equal(corrected.netOwnerPositionMinor, 110000);
  assert.equal(corrected.versionNumber, 2);
  assert.equal(corrected.statementSeriesId, original.statementSeriesId);
  const siblingStatement = finalize(today, today, quote(sibling.ownerEntityId));

  // Nineteen newer zero-value periods make the two rows with the same period and finalization time
  // straddle the 20-row page boundary. All snapshots are finalized by the normal accounting command.
  const zero = JSON.parse(actor(admin, `with periods(property_id,day) as (
      select ${property}::uuid,current_date-days from generate_series(0,11) days
      union all select ${otherSite}::uuid,current_date-days from generate_series(4,11) days
      union all select ${otherSite}::uuid,current_date-3
    )
    select jsonb_agg(public.finalize_owner_statement(${org},${book},${ownerId},periods.property_id,periods.day,periods.day,
      public.get_owner_statement_draft(${org},${book},${ownerId},periods.property_id,periods.day,periods.day)->>'sha256Hex',
      'portal-statement-history-'||gen_random_uuid()::text,null)) from periods;`));
  assert.equal(zero.length, 21);
  assert.ok(zero.every(({ netOwnerPositionMinor }) => netOwnerPositionMinor === 0));

  // The owner retains their portal relationship after the second property's interest has ended.
  sql(`update public.ownership_interests set effective_to=current_date-1
    where organization_id=${org} and owner_entity_id=${ownerId} and property_id=${otherSite};`);
  const statements = JSON.parse(sql(`select jsonb_agg(jsonb_build_object(
      'id',s.id,'periodEnd',s.period_end,'finalizedAt',s.finalized_at,'propertyId',s.property_id,
      'sha256Hex',s.sha256_hex,'netOwnerPositionMinor',s.net_owner_position_minor,'versionNumber',s.version_number
    ) order by s.period_end desc,s.finalized_at desc,s.id desc)
    from reporting.owner_statement_snapshots s where s.organization_id=${org} and s.owner_entity_id=${ownerId};`));
  assert.equal(statements.length, 23);
  assert.equal(statements[19].periodEnd, tiedPeriod);
  assert.equal(statements[20].periodEnd, tiedPeriod);
  assert.equal(statements[19].finalizedAt, statements[20].finalizedAt);
  assert.notEqual(statements[19].id, statements[20].id);
  const accountingState = () => sql(`select jsonb_build_object(
    'statements',(select jsonb_agg(to_jsonb(s) order by s.id) from reporting.owner_statement_snapshots s where organization_id=${org}),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where organization_id=${org}),
    'remittances',(select count(*) from public.owner_remittance_records where organization_id=${org}),
    'audit',(select count(*) from audit.audit_events where organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org}));`);
  return { owner, sibling, original, corrected, siblingStatement, statements, accountingState };
}
