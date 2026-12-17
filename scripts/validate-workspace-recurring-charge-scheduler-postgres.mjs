import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_workspace_rent_scheduler";
const zone = "America/New_York";
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
const json = (value) => `${quote(JSON.stringify(value))}::jsonb`;
const at = (day, hour = "12:00") => `(${quote(day)}::date + time ${quote(hour)}) at time zone ${quote(zone)}`;

function session(child) {
  let output = "";
  let errors = "";
  let closed = false;
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { errors += chunk.toString(); });
  child.stdin.on("error", (error) => { errors += error.message; });
  const done = new Promise((resolve) => {
    child.on("close", () => { closed = true; resolve(); });
  });
  const send = (statement) => child.stdin.write(`${statement}\n`);
  async function receive(prefix) {
    for (let poll = 0; poll < 240; poll++) {
      const line = output.split("\n").find((item) => item.startsWith(prefix));
      if (line) return line.slice(prefix.length);
      if (closed) break;
      await delay(25);
    }
    throw new Error(`Disposable session did not reach ${prefix}. ${errors.trim()}`);
  }
  return {
    send, receive,
    async begin(role = "postgres") {
      send(`begin; set local role ${role}; set local statement_timeout='10s'; select 'PID:'||pg_backend_pid();`);
      return Number(await receive("PID:"));
    },
    async close() {
      if (!closed && !child.stdin.writableEnded) child.stdin.end("rollback;\n\\q\n");
      await done;
    },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const service = (call) => JSON.parse(sql(`set statement_timeout='6s'; set role service_role; select public.${call};`));
  const [today, startedOn, earlyDue, quietDue] = sql(`
    select local_day,local_day-28,local_day-21,local_day-14
    from (select (now() at time zone ${quote(zone)})::date as local_day) d;
  `).split("|");
  async function assertWaiting(leadingPid, followingPid) {
    for (let poll = 0; poll < 120; poll++) {
      if (sql(`select ${leadingPid}=any(pg_blocking_pids(${followingPid}));`) === "t") return;
      await delay(25);
    }
    assert.fail("PostgreSQL did not observe the expected waiting transaction.");
  }

  function createWorkspace(name) {
    const actor = randomUUID();
    sql(`insert into auth.users(id,email,email_confirmed_at)
      values(${quote(actor)},${quote(`${name}@rent-scheduler.example.invalid`)},now());`);
    const { organizationId } = service(`create_organization_as_actor(${quote(actor)},${quote(name)},
      ${quote(`rent-scheduler-${name}`)},'property_manager','US','en-US',${quote(zone)},${quote(binding)},${quote(randomUUID())})`);
    const org = quote(organizationId);
    const owner = (call) => JSON.parse(sql(`set role authenticated; set request.jwt.claim.sub=${quote(actor)};
      set request.jwt.claim.aal='aal2'; select public.${call};`));
    const { operatingEntityId, accountingBookId } = owner(`create_operating_entity_and_book(${org},
      'Synthetic scheduler entity','Synthetic scheduler','US','company','USD','Synthetic scheduler book',${quote(randomUUID())})`);
    const { propertyId } = owner(`create_property(${org},${quote(operatingEntityId)},${quote(accountingBookId)},'US_NATIONAL',
      ${quote(name)},'multifamily','1 Fixture Lane',null,'Richmond','VA','23220','US',${quote(zone)},${quote(randomUUID())})`);
    const property = quote(propertyId);
    return { actor, org, organizationId, owner, accountingBookId, operatingEntityId, propertyId, property };
  }

  function createSchedule(workspace, name, amount, firstDue) {
    const { actor, org, owner, property } = workspace;
    const { unitId } = owner(`create_unit(${org},${property},null,${quote(name)},'Apartment',1,1,500,${quote(randomUUID())})`);
    const [documentId, versionId] = [randomUUID(), randomUUID()];
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${quote(documentId)},${org},${property},${quote(unitId)},'signed_lease','Synthetic signed lease',${quote(actor)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      values(${quote(versionId)},${org},${quote(documentId)},1,'private-documents',${quote(`${versionId}/lease.pdf`)},
        'application/pdf',100,repeat('a',64),'lease.pdf','clean');`);
    const household = { displayName: name, members: [{ firstName: "Synthetic", lastName: name,
      primaryContact: true, financiallyResponsible: true }] };
    const lease = { source: "operator_supplied", startDate: startedOn, rentAmountMinor: amount, currencyCode: "USD",
      rentFrequency: "weekly", signedDocumentId: documentId, signedDocumentVersionId: versionId };
    const { chargeScheduleId, tenancyId, receivableAccountId } = owner(`activate_existing_lease(${org},${property},
      ${quote(unitId)},${json(household)},${json(lease)},0,${quote(firstDue)},${quote(randomUUID())})`);
    return { amount, scheduleId: chargeScheduleId, tenancyId, unitId, receivableAccountId, firstDue };
  }

  const busy = createWorkspace("busy");
  const quiet = createWorkspace("quiet");
  busy.schedules = [createSchedule(busy, "101", 11500, earlyDue), createSchedule(busy, "102", 13000, earlyDue)];
  quiet.schedules = [createSchedule(quiet, "201", 17000, quietDue)];
  const list = (limit = 500, hour) => service(`list_due_workspace_charge_batches(${at(today, hour)},${limit})`);
  const call = (batch, hour) => `generate_workspace_recurring_charges(${at(batch.localDate, hour)},
    ${quote(batch.organizationId)},${quote(batch.timeZone)},${quote(batch.localDate)},${json(batch.schedules)},${quote(batch.workerRunId)})`;
  const batchFor = (selection, workspace) => {
    const batches = selection.batches.filter((batch) => batch.organizationId === workspace.organizationId);
    assert.equal(batches.length, 1);
    const [batch] = batches;
    assert.equal(batch.timeZone, zone);
    assert.equal(batch.localDate, today);
    assert.equal(batch.scheduleCount, batch.schedules.length);
    assert.match(batch.workerRunId, /^rent-workspace-/);
    for (const schedule of batch.schedules) assert.ok(workspace.schedules.some((fixture) => fixture.scheduleId === schedule.scheduleId));
    return batch;
  };
  const receipt = (key) => JSON.parse(sql(`select coalesce((select to_jsonb(r) from private.charge_generation_runs r
    where r.worker_run_id=${quote(key)}),'null'::jsonb);`));
  const scheduleState = (workspace) => JSON.parse(sql(`select jsonb_agg(to_jsonb(s) order by s.id)
    from public.charge_schedules s where s.organization_id=${workspace.org};`));
  const postings = (workspace) => JSON.parse(sql(`
    select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'organization',c.organization_id,'book',c.accounting_book_id,
      'receivable',c.receivable_account_id,'tenancy',c.tenancy_id,'scheduleId',c.charge_schedule_id,'date',c.due_date,
      'amount',c.amount_minor,'currency',c.currency_code,'status',c.status,'journalId',j.id,'journalDate',j.effective_date,
      'journalEntity',j.operating_entity_id,'journalCurrency',j.currency_code,'journalType',j.transaction_type,'source',j.source_id,
      'sourceType',j.source_type,'workerRunId',j.metadata->>'workerRunId',
      'legs',(select jsonb_agg(jsonb_build_object('code',la.account_code,'debit',e.debit_minor,'credit',e.credit_minor,
        'property',e.property_id,'unit',e.unit_id,'tenancy',e.tenancy_id,'receivable',e.receivable_account_id) order by la.account_code)
        from public.journal_entries e join public.ledger_accounts la on la.id=e.ledger_account_id
        where e.journal_transaction_id=j.id and e.organization_id=c.organization_id and e.accounting_book_id=c.accounting_book_id),
      'audits',(select count(*) from audit.audit_events a where a.organization_id=c.organization_id
        and a.action_code='charge.posted' and a.resource_type='charge' and a.resource_id=c.id and a.correlation_id=j.correlation_id),
      'events',(select count(*) from private.outbox_events o where o.organization_id=c.organization_id
        and o.event_type='charge.posted' and o.aggregate_type='charge' and o.aggregate_id=c.id and o.correlation_id=j.correlation_id))
      order by c.charge_schedule_id,c.due_date),'[]'::jsonb)
    from public.charges c join public.journal_transactions j on j.id=c.journal_transaction_id
      and j.organization_id=c.organization_id and j.accounting_book_id=c.accounting_book_id
    where c.organization_id=${workspace.org};`));
  function checkReceipt(workspace, batch, result) {
    assert.equal(result.generatedCount, batch.scheduleCount);
    assert.equal(result.replayed, false);
    assert.equal(result.workerRunId, batch.workerRunId);
    assert.equal(result.runDate, batch.localDate);
    const row = receipt(batch.workerRunId);
    assert.equal(row.state, "completed");
    assert.ok(row.completed_at);
    assert.equal(row.run_date, batch.localDate);
    assert.deepEqual(row.schedule_ids.toSorted(), batch.schedules.map(({ scheduleId }) => scheduleId).toSorted());
    assert.deepEqual(row.response_body, result);
    const entries = postings(workspace).filter((posting) => result.chargeIds.includes(posting.id));
    assert.equal(entries.length, batch.scheduleCount);
    for (const posting of entries) {
      const { scheduleId, nextRunOn } = batch.schedules.find((schedule) => schedule.scheduleId === posting.scheduleId);
      const fixture = workspace.schedules.find((schedule) => schedule.scheduleId === scheduleId);
      assert.equal(posting.organization, workspace.organizationId);
      assert.equal(posting.book, workspace.accountingBookId);
      assert.equal(posting.receivable, fixture.receivableAccountId);
      assert.equal(posting.tenancy, fixture.tenancyId);
      assert.equal(posting.journalEntity, workspace.operatingEntityId);
      assert.equal(posting.source, posting.id);
      assert.equal(posting.sourceType, "charge");
      assert.equal(posting.journalType, "rent_charge");
      assert.equal(posting.date, nextRunOn);
      assert.equal(posting.journalDate, nextRunOn);
      assert.equal(posting.amount, fixture.amount);
      assert.equal(posting.currency, "USD");
      assert.equal(posting.journalCurrency, "USD");
      assert.equal(posting.status, "open");
      assert.equal(posting.workerRunId, batch.workerRunId);
      const scope = { property: workspace.propertyId, unit: fixture.unitId, tenancy: fixture.tenancyId, receivable: fixture.receivableAccountId };
      assert.deepEqual(posting.legs, [
        { ...scope, code: "1100", debit: fixture.amount, credit: 0 },
        { ...scope, code: "4000", debit: 0, credit: fixture.amount },
      ]);
      assert.equal(posting.audits, 1);
      assert.equal(posting.events, 1);
    }
    return row;
  }

  const limited = list(2);
  assert.equal(limited.scheduleLimitReached, true);
  assert.equal(limited.batches.length, 2);
  assert.equal(batchFor(limited, busy).scheduleCount, 1);
  assert.equal(batchFor(limited, quiet).scheduleCount, 1, "Earlier work may not exhaust the shared zone cap ahead of a quiet workspace.");
  const selected = list();
  assert.equal(selected.scheduleLimitReached, false);
  assert.equal(selected.batches.length, 2);
  assert.deepEqual(list(500, "18:00").batches, selected.batches, "Same-date identical selections must have identical IDs.");
  const busyBatch = batchFor(selected, busy);
  const quietBatch = batchFor(selected, quiet);
  assert.notEqual(busyBatch.workerRunId, quietBatch.workerRunId);
  for (const [batch, workspace] of [[busyBatch, busy], [quietBatch, quiet]]) {
    assert.deepEqual(batch.schedules.map(({ scheduleId, nextRunOn }) => [scheduleId, nextRunOn]).toSorted(),
      workspace.schedules.map(({ scheduleId, firstDue }) => [scheduleId, firstDue]).toSorted());
  }
  assert.throws(() => service(call({ ...busyBatch, schedules: quietBatch.schedules })), /INVALID_WORKSPACE_RENT_BATCH/);
  const foreignWorkerRunId = sql(`select private.workspace_rent_batch_id(${busy.org},${quote(zone)},
    ${quote(today)},${json(quietBatch.schedules)});`);
  const foreign = service(call({ ...busyBatch, schedules: quietBatch.schedules, workerRunId: foreignWorkerRunId }));
  assert.deepEqual(foreign, { deferredReason: "stale", deferredSchedules: quietBatch.scheduleCount });
  assert.equal(receipt(busyBatch.workerRunId), null);
  assert.equal(receipt(foreignWorkerRunId), null);
  assert.deepEqual(postings(quiet), []);
  const busyBefore = scheduleState(busy);
  const holder = session(connect(database));
  const busyWorker = session(connect(database));
  try {
    const holderPid = await holder.begin();
    const held = busy.schedules[0].scheduleId;
    holder.send(`select 'HELD:'||id from public.charge_schedules where id=${quote(held)} for update;`);
    assert.equal(await holder.receive("HELD:"), held);
    const workerPid = await busyWorker.begin("service_role");
    busyWorker.send(`select 'BUSY:'||public.${call(busyBatch)}::text;`);
    await assertWaiting(holderPid, workerPid);
    const quietReceipt = service(call(quietBatch));
    const committedQuiet = checkReceipt(quiet, quietBatch, quietReceipt);
    assert.deepEqual(service(call(quietBatch, "18:00")), { ...quietReceipt, replayed: true });
    assert.deepEqual(receipt(quietBatch.workerRunId), committedQuiet);
    assert.throws(() => sql(`select id from public.charge_schedules where id=${quote(held)} for update nowait;`),
      /could not obtain lock/);
    const busyResult = JSON.parse(await busyWorker.receive("BUSY:"));
    assert.deepEqual(busyResult, { deferredReason: "locked", deferredSchedules: busyBatch.scheduleCount });
    busyWorker.send("commit; select 'COMMITTED:yes';");
    assert.equal(await busyWorker.receive("COMMITTED:"), "yes");
    assert.deepEqual(postings(busy), []);
    assert.equal(receipt(busyBatch.workerRunId), null);
    assert.deepEqual(scheduleState(busy), busyBefore);
  } finally {
    await Promise.all([holder.close(), busyWorker.close()]);
  }

  const winner = session(connect(database));
  const contender = session(connect(database));
  let firstBusyResult;
  try {
    const winnerPid = await winner.begin("service_role");
    const contenderPid = await contender.begin("service_role");
    winner.send(`select 'FIRST:'||public.${call(busyBatch)}::text;`);
    firstBusyResult = JSON.parse(await winner.receive("FIRST:"));
    assert.equal(receipt(busyBatch.workerRunId), null, "An uncommitted receipt must not be visible.");
    contender.send(`select 'REPLAY:'||public.${call(busyBatch, "18:00")}::text;`);
    await assertWaiting(winnerPid, contenderPid);
    winner.send("commit; select 'COMMITTED:yes';");
    assert.equal(await winner.receive("COMMITTED:"), "yes");
    assert.deepEqual(JSON.parse(await contender.receive("REPLAY:")), { ...firstBusyResult, replayed: true });
    contender.send("commit; select 'COMMITTED:yes';");
    assert.equal(await contender.receive("COMMITTED:"), "yes");
  } finally {
    await Promise.all([winner.close(), contender.close()]);
  }
  const originalBusyReceipt = checkReceipt(busy, busyBatch, firstBusyResult);
  assert.deepEqual(service(call(busyBatch)), { ...firstBusyResult, replayed: true });
  assert.deepEqual(receipt(busyBatch.workerRunId), originalBusyReceipt);

  const stale = batchFor(list(), busy);
  assert.notEqual(stale.workerRunId, busyBatch.workerRunId);
  const [competed] = stale.schedules;
  const legacy = service(`generate_recurring_charges(${quote(today)},array[${quote(competed.scheduleId)}]::uuid[],
    ${quote(`rent-legacy-fixture-${randomUUID()}`)})`);
  assert.equal(legacy.generatedCount, 1);
  const afterLegacy = scheduleState(busy);
  const laterPeriod = afterLegacy.find(({ id }) => id === competed.scheduleId).next_run_on;
  assert.ok(laterPeriod > competed.nextRunOn && laterPeriod <= today, "The competing post must leave a later period still due.");
  const beforeStale = postings(busy);
  const staleResult = service(call(stale));
  assert.equal(staleResult.deferredReason, "stale");
  assert.equal(staleResult.deferredSchedules, stale.scheduleCount);
  assert.equal(receipt(stale.workerRunId), null);
  assert.deepEqual(postings(busy), beforeStale);
  assert.deepEqual(scheduleState(busy), afterLegacy);
  const fresh = batchFor(list(), busy);
  assert.notEqual(fresh.workerRunId, stale.workerRunId);
  assert.equal(fresh.schedules.find(({ scheduleId }) => scheduleId === competed.scheduleId).nextRunOn, laterPeriod);
  checkReceipt(busy, fresh, service(call(fresh)));

  const closing = batchFor(list(), quiet);
  const beforeClosure = postings(quiet);
  const beforeClosureSchedules = scheduleState(quiet);
  sql(`update public.organizations set status='closing' where id=${quiet.org};`);
  assert.ok(!list().batches.some(({ organizationId }) => organizationId === quiet.organizationId));
  const deferredClosure = service(call(closing));
  assert.equal(deferredClosure.generatedCount, 0);
  assert.equal(deferredClosure.deferredClosureSchedules, closing.scheduleCount);
  assert.equal(receipt(closing.workerRunId), null);
  assert.deepEqual(postings(quiet), beforeClosure);
  assert.deepEqual(scheduleState(quiet), beforeClosureSchedules);
  sql(`update public.organizations set status='active' where id=${quiet.org};`);
  assert.deepEqual(batchFor(list(), quiet), closing);
  checkReceipt(quiet, closing, service(call(closing)));

  for (const [signature, expression] of [
    ["public.list_due_workspace_charge_batches(timestamptz,integer)", `list_due_workspace_charge_batches(${at(today)},2)`],
    ["public.generate_workspace_recurring_charges(timestamptz,uuid,text,date,jsonb,text)", call(busyBatch)],
  ]) {
    assert.equal(sql(`select has_function_privilege('service_role',${quote(signature)},'execute');`), "t");
    for (const role of ["anon", "authenticated"]) {
      assert.throws(() => sql(`set role ${role}; select public.${expression};`), /permission denied/);
    }
  }
  const invariants = JSON.parse(sql(`select jsonb_build_object(
    'unbalanced',(select count(*) from (select sum(debit_minor-credit_minor) from public.journal_entries
      group by journal_transaction_id having sum(debit_minor-credit_minor)<>0) j),
    'duplicatePeriods',(select count(*) from (select charge_schedule_id,due_date,charge_type from public.charges
      group by charge_schedule_id,due_date,charge_type having count(*)>1) duplicates),
    'payments',(select count(*) from public.payments),'paymentAttempts',(select count(*) from public.payment_attempts),
    'providerConnections',(select count(*) from public.provider_connections),'providerWebhooks',(select count(*) from private.provider_webhook_events),
    'notificationJobs',(select count(*) from private.notification_jobs));`));
  assert.deepEqual(invariants, { unbalanced: 0, duplicatePeriods: 0, payments: 0, paymentAttempts: 0,
    providerConnections: 0, providerWebhooks: 0, notificationJobs: 0 });
  console.log(JSON.stringify({ postgres, migrations, sameZoneWorkspaceFairness: true, actualBusyWaitObserved: true,
    heldWorkspaceDeferredWithoutReceipt: true,
    quietWorkspaceCommittedWhileBusyLocked: true, concurrentExactReceiptReplay: true, staleOverdueSnapshotDidNotPost: true,
    freshSelectionCaughtUp: true, exactClosureAndResume: true, serviceOnly: true, foreignScopeRejected: true, invariants }));
});
