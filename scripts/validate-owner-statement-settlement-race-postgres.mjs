import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_owner_statement_settlement_race";
const originalMinor = 55000;
const correctedMinor = 39000;
const remittanceMinor = 30000;

function openSession(child, userId, isolation = "read committed") {
  let output = "";
  let errors = "";
  let closed = false;
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { errors += chunk.toString(); });
  child.on("close", () => { closed = true; });
  child.stdin.on("error", (error) => { errors += error.message; });
  const send = (statement) => child.stdin.write(`${statement}\n`);
  send(`\\set ON_ERROR_STOP off
    begin isolation level ${isolation}; set local statement_timeout='12s'; set local role authenticated;
    set local request.jwt.claim.sub=${quote(userId)}; set local request.jwt.claim.aal='aal2';
    set local request.jwt.claims=${quote(JSON.stringify({ sub: userId, aal: "aal2" }))};
    select 'PID:'||pg_backend_pid()||':'||pg_current_snapshot()::text;`);
  return {
    send,
    async until(pattern, stream = "stdout") {
      for (let index = 0; index < 240; index += 1) {
        const match = (stream === "stderr" ? errors : output).match(pattern);
        if (match) return match[1];
        if (closed) break;
        await pause(25);
      }
      throw new Error(`Expected ${pattern} from the disposable session. ${output.slice(-1000)} ${errors.slice(-1000)}`);
    },
    close() { if (!closed) child.stdin.end("rollback;\n\\q\n"); },
  };
}

async function runRace(connect, fixture, [leading, contender], { rejection, isolation } = {}) {
  const leader = openSession(connect(database), leading.actor.id);
  const waiting = openSession(connect(database), contender.actor.id, isolation);
  const call = (session, rpc) => session.send(`select 'RECEIPT:'||public.${rpc}::text;\n\\echo RESULT :SQLSTATE`);
  const receipt = async (session) => JSON.parse(await session.until(/^RECEIPT:(\{[^\n]+\})$/m));
  const commit = async (session) => {
    session.send("commit;\n\\echo COMMIT :SQLSTATE");
    assert.equal(await session.until(/^COMMIT (\S+)$/m), "00000");
  };
  try {
    const [leaderPid, waitingPid] = (await Promise.all([
      leader.until(/^PID:(\d+):/m), waiting.until(/^PID:(\d+):/m),
    ])).map(Number);
    call(leader, leading.rpc);
    assert.equal(await leader.until(/^RESULT (\S+)$/m), "00000");
    const first = await receipt(leader);
    call(waiting, contender.rpc);
    let blocked = false;
    for (let index = 0; index < 100 && !blocked; index += 1) {
      blocked = fixture.sql(`select ${leaderPid}=any(pg_blocking_pids(${waitingPid}));`) === "t";
      if (!blocked) await pause(20);
    }
    assert.ok(blocked, "The competing accounting command must wait on the first PostgreSQL transaction.");
    await commit(leader);
    const waitingState = await waiting.until(/^RESULT (\S+)$/m);
    assert.equal(waitingState, rejection?.state ?? "00000");
    if (rejection) {
      await waiting.until(rejection.message, "stderr");
      return { first, waitingState, second: null };
    }
    const second = await receipt(waiting);
    await commit(waiting);
    return { first, waitingState, second };
  } finally {
    waiting.close();
    leader.close();
  }
}

function prepareRace(psql) {
  const nonce = randomUUID().slice(0, 8);
  const identities = ["admin", "operator", "other-staff", "owner-a", "owner-b", "resident"].map((label) => ({
    id: randomUUID(), email: `${label}-${nonce}@owner-race.example.invalid`,
  }));
  psql(database, `insert into auth.users(id,email,email_confirmed_at) values ${identities
    .map(({ id, email }) => `(${quote(id)},${quote(email)},now())`).join(",")};`);
  const fixture = prepareMaintenancePostgresFixture(psql, database, identities);
  const { sql, command, org, book, property, episode, periodStart, periodEnd, today, owners, admin, predecessor } = fixture;
  const owner = quote(owners[0].ownerEntityId);
  const statementArgs = [org, book, owner, property, quote(periodStart), quote(periodEnd)].join(",");
  const draft = () => command(admin, `get_owner_statement_draft(${statementArgs})`);
  const finalize = (hash, reason = "null") => `finalize_owner_statement(${statementArgs},${quote(hash)},${quote(randomUUID())},${reason})`;
  const rent = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(
    ${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],${quote(randomUUID())});`));
  assert.equal(rent.generatedCount, 1);
  const opening = draft();
  assert.equal(opening.netOwnerPositionMinor, originalMinor);
  const v1 = command(admin, finalize(opening.sha256Hex));
  const v1Id = quote(v1.statementSnapshotId);
  const originalRecords = () => JSON.parse(sql(`select jsonb_build_object(
    'snapshot',(select to_jsonb(s) from reporting.owner_statement_snapshots s where organization_id=${org} and id=${v1Id}),
    'accrual',(select to_jsonb(j) from public.journal_transactions j where organization_id=${org}
      and accounting_book_id=${book} and source_type='owner_statement_snapshot' and source_id=${v1Id}),
    'accrualEntries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e
      join public.journal_transactions j on j.organization_id=e.organization_id and j.id=e.journal_transaction_id
      where e.organization_id=${org} and j.source_type='owner_statement_snapshot' and j.source_id=${v1Id}));`));
  const originals = originalRecords();

  const vendorMinor = 32000;
  const order = fixture.createOrder(predecessor, "owner statement correction", vendorMinor);
  fixture.transition(predecessor, order.workOrderId, 1, "accept");
  fixture.transition(predecessor, order.workOrderId, 2, "schedule");
  fixture.transition(predecessor, order.workOrderId, 3, "start");
  assert.equal(fixture.transition(predecessor, order.workOrderId, 4, "complete", String(vendorMinor)).status, "awaiting_approval");
  let completed;
  for (const interest of owners) {
    const approval = JSON.parse(sql(`select jsonb_build_object('id',id,'version',version) from public.owner_approval_requests
      where organization_id=${org} and work_order_id=${quote(order.workOrderId)}
        and owner_entity_id=${quote(interest.ownerEntityId)} and status='pending';`));
    completed = command(interest.who, `respond_to_owner_approval(${quote(approval.id)},'approved','Reviewed fixture invoice',
      ${approval.version},${quote(randomUUID())})`);
  }
  assert.equal(completed?.workOrderStatus, "completed");
  fixture.transition(predecessor, order.workOrderId, completed.workOrderVersion, "close");
  command(admin, `record_work_order_cost(${org},${quote(order.workOrderId)},${vendorMinor},'USD',
    'Approved synthetic invoice',${quote(randomUUID())})`);
  const corrected = draft();
  assert.equal(corrected.expenseMinor, vendorMinor / 2);
  assert.equal(corrected.netOwnerPositionMinor, correctedMinor);

  const evidence = quote(randomUUID());
  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
    values(${evidence},${org},${property},'owner_remittance_evidence','Synthetic prior owner receipt',${quote(admin.id)});
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
      sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${evidence},1,'private-documents',
      ${quote(`fixtures/${randomUUID()}/owner-receipt.pdf`)},'application/pdf',128,${quote("a".repeat(64))},'owner-receipt.pdf',${quote(admin.id)},'clean');`);
  const correction = finalize(corrected.sha256Hex, quote("Include approved vendor invoice"));
  const remittance = (key = randomUUID(), amountMinor = remittanceMinor) => `record_owner_remittance(${org},${owner},${property},${v1Id},${amountMinor},
    'USD',${quote(today)},'SYNTHETIC-EXTERNAL-OWNER-PAYMENT',${evidence},${quote(key)})`;
  return { ...fixture, owner, v1, v1Id, corrected, correction, remittance, originalRecords, originals };
}

function inviteAccountant({ sql, command, admin, org, property }) {
  const id = randomUUID();
  const email = `accountant-${id.slice(0, 8)}@owner-race.example.invalid`;
  sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(id)},${quote(email)},now());`);
  const token = createHash("sha256").update(randomUUID()).digest("hex");
  const invite = command(admin, `invite_staff_member(${org},${quote(id)},${quote(email)},'accountant',
    array[${property}]::uuid[],now(),null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},
    'Confirm scoped accounting authority',${quote(randomUUID())})`);
  const staff = { id, email };
  assert.equal(command(staff, `accept_staff_invitation(${quote(token)})`).status, "active");
  const membership = quote(invite.membershipId);
  const version = Number(sql(`select version from public.organization_memberships where organization_id=${org} and id=${membership};`));
  const revoke = `revoke_staff_membership(${membership},${version},'End the fixture accountant assignment',${quote(randomUUID())})`;
  return { staff, revoke };
}

function financialHistory({ sql, org }) {
  const read = (table, where) => `(select coalesce(jsonb_agg(to_jsonb(r) order by id),'[]') from ${table} r
    where organization_id=${org}${where ? ` and ${where}` : ""})`;
  return JSON.parse(sql(`select jsonb_build_object(
    'statements',${read("reporting.owner_statement_snapshots")},
    'remittances',${read("public.owner_remittance_records")},
    'journals',${read("public.journal_transactions")},
    'entries',${read("public.journal_entries")},
    'receipts',${read("private.idempotency_records", "route in ('FinalizeOwnerStatement','RecordOwnerRemittance')")},
    'audits',${read("audit.audit_events", "resource_type in ('owner_statement_snapshot','owner_remittance_record')")},
    'events',${read("private.outbox_events", "aggregate_type in ('owner_statement_snapshot','owner_remittance_record')")});`));
}

async function verifyStaffAuthority({ psql, connect }) {
  const serialization = { state: "40001", message: /ERROR:\s+could not serialize access due to concurrent update/ };
  const results = [];
  for (const action of [
    { name: "finalize", scopeError: "OWNER_STATEMENT_SCOPE_DENIED", journalType: "owner_statement_accrual_correction" },
    { name: "remittance", scopeError: "OWNER_REMITTANCE_SCOPE_DENIED", journalType: "owner_remittance" },
  ]) {
    for (const scenario of [
      { name: "staff-write-first", accountingFirst: true },
      { name: "revocation-first", rejection: { state: "42501", message: new RegExp(action.scopeError) } },
      { name: "stale-staff-snapshot", isolation: "repeatable read", rejection: serialization },
    ]) {
      const fixture = prepareRace(psql);
      const { admin, command, org, sql, originalRecords, originals, v1, corrected } = fixture;
      const { staff, revoke } = inviteAccountant(fixture);
      const rpc = action.name === "finalize" ? fixture.correction : fixture.remittance();
      const accounting = { actor: staff, rpc };
      const revocation = { actor: admin, rpc: revoke };
      const before = financialHistory(fixture);
      const ordered = scenario.accountingFirst ? [accounting, revocation] : [revocation, accounting];
      const { first, second, waitingState } = await runRace(connect, fixture, ordered, scenario);
      const revoked = scenario.accountingFirst ? second : first;
      assert.equal(revoked.status, "revoked");
      assert.throws(() => command(staff, rpc), new RegExp(action.scopeError));
      const afterRace = financialHistory(fixture);
      if (!scenario.accountingFirst) assert.deepEqual(afterRace, before);
      const authorized = scenario.accountingFirst ? first : command(admin, rpc);
      const after = financialHistory(fixture);
      if (!scenario.accountingFirst) assert.deepEqual(command(admin, rpc), authorized);
      assert.deepEqual(financialHistory(fixture), after);
      assert.deepEqual(originalRecords(), originals);

      const journal = after.journals.filter((entry) => entry.transaction_type === action.journalType);
      assert.equal(journal.length, 1);
      assert.equal(journal[0].created_by, scenario.accountingFirst ? staff.id : admin.id);
      const entries = after.entries.filter((entry) => entry.journal_transaction_id === journal[0].id);
      assert.equal(entries.length, action.name === "finalize" ? 4 : 2);
      assert.equal(entries.reduce((sum, entry) => sum + entry.debit_minor - entry.credit_minor, 0), 0);
      for (const entry of entries) {
        assert.equal(entry.accounting_book_id, fixture.book.slice(1, -1));
        assert.equal(entry.property_id, fixture.primaryProperty);
        assert.equal(entry.owner_entity_id, fixture.owners[0].ownerEntityId);
      }
      assert.equal(after.journals.length, before.journals.length + 1);
      assert.equal(after.receipts.length, before.receipts.length + 1);
      assert.equal(after.audits.length, before.audits.length + 1);
      assert.equal(after.events.length, before.events.length + 2);
      const payable = action.name === "finalize" ? correctedMinor : originalMinor - remittanceMinor;
      const viewedId = action.name === "finalize" ? authorized.statementSnapshotId : v1.statementSnapshotId;
      const view = command(admin, `get_owner_statement_detail(${quote(viewedId)})`);
      assert.equal(view.ownerPayableMinor, payable);
      if (action.name === "finalize") {
        assert.equal(after.statements.length, 2);
        assert.equal(after.remittances.length, 0);
        assert.equal(view.supersedesSnapshotId, v1.statementSnapshotId);
        assert.equal(view.sha256Hex, corrected.sha256Hex);
      } else {
        assert.equal(after.statements.length, 1);
        assert.equal(after.remittances.length, 1);
        assert.equal(after.remittances[0].id, authorized.remittanceId);
        assert.equal(after.remittances[0].statement_snapshot_id, v1.statementSnapshotId);
        assert.equal(view.remittances[0].remittanceId, authorized.remittanceId);
      }
      const unbalanced = Number(sql(`select count(*) from (select journal_transaction_id from public.journal_entries
        where organization_id=${org} group by journal_transaction_id having sum(debit_minor-credit_minor)<>0) q;`));
      assert.equal(unbalanced, 0);
      results.push({ action: action.name, case: scenario.name, lockWaitObserved: true, contenderSqlState: waitingState,
        ownerPayableMinor: payable, authorizedAccountingWrites: 1, revokedStaffReplayDenied: true,
        rejectedAccountingEffects: scenario.accountingFirst ? null : 0, unbalanced });
    }
  }
  return results;
}

async function verifyCorrectionBlockedByRemittance(psql, connect) {
  const fixture = prepareRace(psql);
  const { admin, command, successor, correction, remittance, v1, v1Id, originalRecords, originals } = fixture;
  const externalRemittanceMinor = 45000;
  const paymentKey = randomUUID();
  const payment = remittance(paymentKey, externalRemittanceMinor);
  const before = financialHistory(fixture);
  const { first: paid, waitingState, second } = await runRace(connect, fixture, [
    { actor: admin, rpc: payment },
    { actor: admin, rpc: correction },
  ], { rejection: { state: "23514", message: /ERROR:\s+OWNER_PAYABLE_BELOW_REMITTED\b/ } });
  assert.equal(second, null);
  assert.equal(paid.availableOwnerPayableMinor, originalMinor - externalRemittanceMinor);
  const after = financialHistory(fixture);
  assert.deepEqual(after.statements, before.statements);
  function addedRows(key, count) {
    const existingIds = new Set(before[key].map(({ id }) => id));
    assert.deepEqual(after[key].filter(({ id }) => existingIds.has(id)), before[key], `Original ${key} changed`);
    const added = after[key].filter(({ id }) => !existingIds.has(id));
    assert.equal(added.length, count, `Unexpected new ${key}`);
    return added;
  }
  const ownerId = fixture.owners[0].ownerEntityId;
  const [record] = addedRows("remittances", 1);
  assert.equal(record.id, paid.remittanceId);
  assert.equal(record.statement_snapshot_id, v1.statementSnapshotId);
  assert.equal(record.amount_minor, externalRemittanceMinor);
  assert.equal(record.journal_transaction_id, paid.journalTransactionId);
  const [journal] = addedRows("journals", 1);
  assert.equal(journal.id, paid.journalTransactionId);
  assert.equal(journal.transaction_type, "owner_remittance");
  assert.equal(journal.source_type, "owner_remittance_record");
  assert.equal(journal.source_id, record.id);
  const entries = addedRows("entries", 2);
  assert.equal(entries.reduce((sum, entry) => sum + entry.debit_minor, 0), externalRemittanceMinor);
  assert.equal(entries.reduce((sum, entry) => sum + entry.credit_minor, 0), externalRemittanceMinor);
  for (const entry of entries) {
    assert.equal(entry.journal_transaction_id, journal.id);
    assert.equal(entry.accounting_book_id, fixture.book.slice(1, -1));
    assert.equal(entry.property_id, fixture.primaryProperty);
    assert.equal(entry.owner_entity_id, ownerId);
  }
  const [receipt] = addedRows("receipts", 1);
  assert.deepEqual([receipt.route, receipt.idempotency_key, receipt.state, receipt.response_status],
    ["RecordOwnerRemittance", paymentKey, "completed", 201]);
  assert.deepEqual([receipt.resource_type, receipt.resource_id, receipt.actor_user_id], ["owner_remittance_record", record.id, admin.id]);
  assert.deepEqual(receipt.response_body, paid);
  const [audit] = addedRows("audits", 1);
  assert.deepEqual([audit.action_code, audit.resource_type, audit.resource_id, audit.correlation_id],
    ["owner_remittance.recorded", "owner_remittance_record", record.id, journal.correlation_id]);
  const events = addedRows("events", 2);
  assert.deepEqual(events.map(({ event_type }) => event_type).sort(), ["notification.requested", "owner_remittance.recorded"]);
  for (const event of events) {
    assert.deepEqual([event.aggregate_type, event.aggregate_id, event.correlation_id],
      ["owner_remittance_record", record.id, journal.correlation_id]);
  }
  const recorded = events.find(({ event_type }) => event_type === "owner_remittance.recorded").payload;
  assert.deepEqual([recorded.remittanceId, recorded.ownerId, recorded.propertyId, recorded.statementSnapshotId, recorded.amountMinor],
    [record.id, ownerId, fixture.primaryProperty, v1.statementSnapshotId, externalRemittanceMinor]);
  const notification = events.find(({ event_type }) => event_type === "notification.requested").payload;
  assert.deepEqual([notification.recipientId, notification.resourceId, notification.templateCode],
    [ownerId, record.id, "owner_remittance_recorded"]);
  assert.deepEqual(originalRecords(), originals);
  assert.throws(() => command(admin, correction), /OWNER_PAYABLE_BELOW_REMITTED/);
  assert.deepEqual(command(admin, payment), paid);
  const detail = command(admin, `get_owner_statement_detail(${v1Id})`);
  assert.equal(detail.statementSnapshotId, v1.statementSnapshotId);
  assert.equal(detail.sha256Hex, v1.sha256Hex);
  assert.equal(detail.ownerPayableMinor, paid.availableOwnerPayableMinor);
  assert.deepEqual(detail.remittances.map(({ remittanceId, amountMinor }) => [remittanceId, amountMinor]),
    [[paid.remittanceId, externalRemittanceMinor]]);
  assert.throws(() => command(successor, `get_owner_statement_detail(${v1Id})`), /OWNER_STATEMENT_NOT_FOUND/);
  assert.deepEqual(financialHistory(fixture), after);
  return { lockWaitObserved: true, contenderSqlState: waitingState, refusalCode: "OWNER_PAYABLE_BELOW_REMITTED",
    externalRemittanceMinor, draftNetOwnerPositionMinor: correctedMinor, currentOwnerPayableMinor: paid.availableOwnerPayableMinor,
    originalSnapshotAndRemittancePreserved: true, balancedRemittance: true, restrictedPropertyDenied: true, rejectedCorrectionEffects: 0 };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const cases = [];
  for (const scenario of [
    { name: "correction-then-remittance", correctionFirst: true,
      rejection: { state: "40001", message: /ERROR:\s+OWNER_STATEMENT_VERSION_SUPERSEDED\b/ } },
    { name: "remittance-then-correction", correctionFirst: false },
    { name: "stale-repeatable-read-remittance", correctionFirst: true, isolation: "repeatable read",
      rejection: { state: "40001", message: /ERROR:\s+could not serialize access due to concurrent update/ } },
  ]) {
    const fixture = prepareRace(psql);
    const { sql, command, admin, org, book, property, owner, v1, v1Id, corrected, correction, remittance, originalRecords, originals } = fixture;
    const remittanceKey = randomUUID();
    const payments = remittance(remittanceKey);
    const ordered = (scenario.correctionFirst ? [correction, payments] : [payments, correction]).map((rpc) => ({ actor: admin, rpc }));
    const { first, waitingState, second } = await runRace(connect, fixture, ordered, scenario);
    const [finalized, paid] = scenario.correctionFirst ? [first, second] : [second, first];
    assert.equal(finalized.versionNumber, 2);
    assert.equal(finalized.statementSeriesId, v1.statementSeriesId);
    assert.equal(finalized.sha256Hex, corrected.sha256Hex);
    assert.deepEqual(command(admin, correction), finalized);
    assert.deepEqual(originalRecords(), originals);
    const v2Id = quote(finalized.statementSnapshotId);
    const view = command(admin, `get_owner_statement_detail(${v2Id})`);
    const remaining = correctedMinor - (paid ? remittanceMinor : 0);
    assert.equal(view.ownerPayableMinor, remaining);
    assert.equal(view.snapshot.netOwnerPositionMinor, correctedMinor);
    assert.equal(view.supersedesSnapshotId, v1.statementSnapshotId);
    assert.throws(() => command(admin, remittance()), /OWNER_STATEMENT_VERSION_SUPERSEDED/);

    function journalLines(type, sourceId) {
      const rows = JSON.parse(sql(`select jsonb_agg(jsonb_build_array(a.account_code,e.debit_minor,e.credit_minor,
        e.accounting_book_id,e.property_id,e.owner_entity_id) order by a.account_code,e.debit_minor desc) from public.journal_entries e
        join public.journal_transactions j on j.organization_id=e.organization_id and j.id=e.journal_transaction_id
        join public.ledger_accounts a on a.organization_id=e.organization_id and a.accounting_book_id=e.accounting_book_id and a.id=e.ledger_account_id
        where j.organization_id=${org} and j.transaction_type=${quote(type)} and j.source_id=${quote(sourceId)};`));
      const dimensions = [book, property, owner].map((value) => value.slice(1, -1));
      assert.ok(rows?.length > 0);
      for (const row of rows) assert.deepEqual(row.slice(3), dimensions);
      return rows.map((row) => row.slice(0, 3));
    }
    assert.deepEqual(journalLines("owner_statement_accrual_correction", finalized.statementSnapshotId), [
      ["2100", originalMinor, 0], ["2100", 0, correctedMinor], ["3905", correctedMinor, 0], ["3905", 0, originalMinor],
    ]);
    if (paid) {
      assert.equal(paid.availableOwnerPayableMinor, originalMinor - remittanceMinor);
      assert.deepEqual(command(admin, payments), paid);
      assert.deepEqual(view.remittances.map(({ remittanceId, amountMinor }) => [remittanceId, amountMinor]), [[paid.remittanceId, remittanceMinor]]);
      assert.deepEqual(journalLines("owner_remittance", paid.remittanceId), [
        ["1040", 0, remittanceMinor], ["2100", remittanceMinor, 0],
      ]);
    } else {
      assert.deepEqual(view.remittances, []);
    }
    const state = JSON.parse(sql(`select jsonb_build_object(
      'snapshots',(select count(*) from reporting.owner_statement_snapshots where organization_id=${org}),
      'linkedRemittances',(select count(*) from public.owner_remittance_records where organization_id=${org}
        and statement_snapshot_id=${v1Id} and amount_minor=${remittanceMinor} and paid_outside_crecy),
      'remittances',(select count(*) from public.owner_remittance_records where organization_id=${org}),
      'remittanceKeys',(select count(*) from private.idempotency_records where organization_id=${org} and route='RecordOwnerRemittance'),
      'correctionJournals',(select count(*) from public.journal_transactions where organization_id=${org} and transaction_type='owner_statement_accrual_correction'),
      'remittanceJournals',(select count(*) from public.journal_transactions where organization_id=${org} and transaction_type='owner_remittance'),
      'statementAudits',(select count(*) from audit.audit_events where organization_id=${org} and action_code='owner_statement.finalized'),
      'remittanceAudits',(select count(*) from audit.audit_events where organization_id=${org} and action_code='owner_remittance.recorded'),
      'statementEvents',(select count(*) from private.outbox_events where organization_id=${org} and event_type='owner_statement.finalized'),
      'remittanceEvents',(select count(*) from private.outbox_events where organization_id=${org} and event_type='owner_remittance.recorded'),
      'unbalanced',(select count(*) from (select accounting_book_id,journal_transaction_id from public.journal_entries where organization_id=${org}
        group by accounting_book_id,journal_transaction_id having sum(debit_minor-credit_minor)<>0) q),
      'paymentAttempts',(select count(*) from public.payment_attempts where organization_id=${org}),
      'providerConnections',(select count(*) from public.provider_connections where organization_id=${org}));`));
    const receiptCount = paid ? 1 : 0;
    assert.deepEqual(state, { snapshots: 2, linkedRemittances: receiptCount, remittances: receiptCount, remittanceKeys: receiptCount,
      correctionJournals: 1, remittanceJournals: receiptCount, statementAudits: 2, remittanceAudits: receiptCount,
      statementEvents: 2, remittanceEvents: receiptCount, unbalanced: 0, paymentAttempts: 0, providerConnections: 0 });
    cases.push({ name: scenario.name, lockWaitObserved: true, contenderSqlState: waitingState,
      contenderResult: scenario.isolation ? "serialization_failure" : scenario.correctionFirst ? "OWNER_STATEMENT_VERSION_SUPERSEDED" : "committed",
      ownerPayableMinor: remaining, ...state });
  }
  const payableConflict = await verifyCorrectionBlockedByRemittance(psql, connect);
  const staffAuthority = await verifyStaffAuthority({ psql, connect });
  console.log(JSON.stringify({ postgres, migrations, v1OwnerPayableMinor: originalMinor,
    v2OwnerPositionMinor: correctedMinor, externalRemittanceMinor: remittanceMinor, cases, staffAuthority, payableConflict }));
});
