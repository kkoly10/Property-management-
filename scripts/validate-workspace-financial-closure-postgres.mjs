import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => value == null ? "null" : "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => `${quote(JSON.stringify(value))}::jsonb`;
const database = "crecy_financial_closure";
const rent = 12500;

function session(child) {
  let output = "";
  let errors = "";
  let ended = false;
  child.stdout.on("data", chunk => { output += chunk.toString(); });
  child.stderr.on("data", chunk => { errors += chunk.toString(); });
  child.on("exit", () => { ended = true; });
  const send = (statement) => child.stdin.write(`${statement}\n`);
  const until = async (pattern) => {
    for (let poll = 0; poll < 320; poll++) {
      const result = output.match(pattern);
      if (result) return result;
      if (ended) break;
      await delay(25);
    }
    throw new Error(`Expected ${pattern} from the disposable session. ${output.slice(-500)} ${errors.slice(-500)}`);
  };
  return {
    send, until,
    async start(context = "") {
      send(`${context} begin; set local statement_timeout='12s'; select 'PID:' || pg_backend_pid();`);
      return Number((await until(/PID:(\d+)/))[1]);
    },
    close() { if (!ended) child.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const as = (user, assurance = "aal2") => (statement) => sql(`set role authenticated;
    set request.jwt.claim.sub=${quote(user)}; set request.jwt.claim.aal=${quote(assurance)}; ${statement}`);
  const service = (statement) => sql(`set role service_role; ${statement}`);
  const rpc = (run, call) => JSON.parse(run(`select public.${call};`));
  const [today, lastWeek, nextWeek] = sql("select current_date,current_date-7,current_date+7;").split("|");
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const financeReader = randomUUID();
  const outsider = randomUUID();
  const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
  sql(`insert into auth.users(id,email,email_confirmed_at) values
    (${quote(ownerA)},'closure-a@example.invalid',now()),(${quote(ownerB)},'closure-b@example.invalid',now()),
    (${quote(financeReader)},'closure-reader@example.invalid',now()),(${quote(outsider)},'closure-outsider@example.invalid',now());`);

  function workspace(owner, name) {
    const operator = as(owner);
    const { organizationId } = rpc(service, `create_organization_as_actor(${quote(owner)},${quote(name)},${quote(randomUUID())},
      'property_manager','US','en-US','UTC',${quote(binding)},${quote(randomUUID())})`);
    const org = quote(organizationId);
    const book = rpc(operator, `create_operating_entity_and_book(${org},'Fixture LLC','Fixture','US','company','USD',
      'Closure fixture book',${quote(randomUUID())})`);
    return { organizationId, org, owner, operator, ...book };
  }

  function tenancy(workspace, name, firstDueOn) {
    const { org, operator, owner, operatingEntityId, accountingBookId } = workspace;
    const { propertyId } = rpc(operator, `create_property(${org},${quote(operatingEntityId)},${quote(accountingBookId)},
      'US_NATIONAL',${quote(name)},'single_family','17 Example Avenue',null,'Richmond','VA','23220','US','UTC',${quote(randomUUID())})`);
    const property = quote(propertyId);
    const { unitId } = rpc(operator, `create_unit(${org},${property},null,'Fixture','Suite',1,1,500,${quote(randomUUID())})`);
    const documentId = randomUUID();
    const versionId = randomUUID();
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${quote(documentId)},${org},${property},${quote(unitId)},'signed_lease','Synthetic lease',${quote(owner)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status) values(${quote(versionId)},${org},${quote(documentId)},1,
        'private-documents',${quote(`${versionId}/lease.pdf`)},'application/pdf',100,repeat('a',64),'lease.pdf','clean');`);
    const household = { displayName: name, members: [{ firstName: "Fixture", lastName: "Resident", primaryContact: true, financiallyResponsible: true }] };
    const lease = { source: "operator_supplied", startDate: lastWeek, rentAmountMinor: rent, currencyCode: "USD",
      rentFrequency: "weekly", signedDocumentId: documentId, signedDocumentVersionId: versionId };
    const result = rpc(operator, `activate_existing_lease(${org},${property},${quote(unitId)},${json(household)},${json(lease)},
      0,${quote(firstDueOn)},${quote(randomUUID())})`);
    assert.equal(result.signedDocumentVersionId, versionId);
    return { propertyId, ...result };
  }

  const closing = workspace(ownerA, "Closing workspace fixture");
  const other = workspace(ownerB, "Continuing workspace fixture");
  const scoped = tenancy(closing, "Authorized property", lastWeek);
  const sibling = tenancy(closing, "Sibling property", lastWeek);
  const independent = tenancy(other, "Independent workspace property", today);
  const membership = randomUUID();
  sql(`begin;
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values(${quote(membership)},${closing.org},${quote(financeReader)},'property_manager','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values(${closing.org},${quote(membership)},${quote(scoped.propertyId)});
    commit;`);

  const ids = (...rows) => `array[${rows.map(row => quote(row.chargeScheduleId)).join(",")}]::uuid[]`;
  const run = (date, key, ...rows) => `generate_recurring_charges(${quote(date)},${ids(...rows)},${quote(key)})`;
  const receipt = (row, chargeId, reference) => {
    const evidence = randomUUID();
    const version = randomUUID();
    sql(`insert into public.documents(id,organization_id,property_id,tenancy_id,document_type,title,created_by)
      values(${quote(evidence)},${closing.org},${quote(row.propertyId)},${quote(row.tenancyId)},'payment_evidence',
        'Synthetic historical payment proof',${quote(ownerA)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,upload_status) values(${quote(version)},${closing.org},${quote(evidence)},1,
        'private-documents',${quote(`${version}/receipt.pdf`)},'application/pdf',100,repeat('b',64),'receipt.pdf','clean');`);
    return rpc(closing.operator, `record_manual_payment(${closing.org},${quote(row.tenancyId)},
      'check',${rent},'USD',now(),'Private closure fixture payment',${quote(evidence)},${json([{ chargeId, amountMinor: rent }])},
      ${quote(reference)},${quote(randomUUID())})`);
  };
  for (const [row, key] of [[scoped, "scoped-history"], [sibling, "sibling-history"]]) {
    const generation = rpc(service, run(lastWeek, key, row));
    assert.equal(generation.generatedCount, 1);
    row.payment = receipt(row, generation.chargeIds[0], key);
  }

  const selectDue = () => rpc(service, `list_due_charge_schedule_batches(clock_timestamp(),500)`).batches.flatMap(batch => batch.scheduleIds);
  const changeStatus = (status) => `update public.organizations set status=${quote(status)} where id=${closing.org};`;
  const scopedExport = (org, propertyId = null, bookId = null) =>
    `get_operator_payment_export_for_organization(${org},null,null,${quote(propertyId)},${quote(bookId)})`;
  const reader = as(financeReader);

  async function assertWaiting(leadingPid, followingPid) {
    for (let poll = 0; poll < 120; poll++) {
      if (sql(`select ${leadingPid}=any(pg_blocking_pids(${followingPid}));`) === "t") return;
      await delay(25);
    }
    assert.fail("The conflicting operation did not wait for the workspace admission fence.");
  }

  const assertScopedHistory = () => {
    const visible = rpc(reader, scopedExport(closing.org));
    assert.deepEqual(visible.items.map(item => item.paymentId), [scoped.payment.paymentId]);
    assert.doesNotMatch(JSON.stringify(visible), /Private closure fixture payment/);
    assert.equal(rpc(closing.operator, scopedExport(closing.org)).rowCount, 2);
    assert.throws(() => rpc(reader, scopedExport(closing.org, sibling.propertyId)), /PROPERTY_SCOPE_DENIED/);
    assert.throws(() => rpc(reader, scopedExport(closing.org, null, other.accountingBookId)), /BOOK_SCOPE_DENIED/);
    assert.throws(() => rpc(as(outsider), scopedExport(closing.org)), /ORGANIZATION_SCOPE_DENIED/);
    assert.throws(() => rpc(as(financeReader, "aal1"), scopedExport(closing.org)), /MFA_REQUIRED/);
  };

  assert.ok(selectDue().includes(scoped.chargeScheduleId));
  const closeFirst = session(connect(database));
  const deferredWorker = session(connect(database));
  const deferredRun = run(today, "closing-first-snapshot", scoped);
  try {
    const [closer, worker] = await Promise.all([closeFirst.start(), deferredWorker.start("set role service_role;")]);
    closeFirst.send(`${changeStatus("closing")} select 'CLOSING_SET';`);
    await closeFirst.until(/CLOSING_SET/);
    deferredWorker.send(`select 'RESULT:' || public.${deferredRun}::text;`);
    await assertWaiting(closer, worker);
    closeFirst.send("commit; select 'CLOSING_COMMITTED';");
    await closeFirst.until(/CLOSING_COMMITTED/);
    const deferred = JSON.parse((await deferredWorker.until(/RESULT:(\{[^\n]+\})/))[1]);
    assert.equal(deferred.generatedCount, 0);
    assert.equal(deferred.deferredClosureSchedules, 1);
    deferredWorker.send("commit; select 'DEFERRED_COMMITTED';");
    await deferredWorker.until(/DEFERRED_COMMITTED/);
  } finally {
    closeFirst.close();
    deferredWorker.close();
  }

  assert.equal(sql("select count(*) from private.charge_generation_runs where worker_run_id='closing-first-snapshot';"), "0");
  assert.equal(sql(`select next_run_on from public.charge_schedules where id=${quote(scoped.chargeScheduleId)};`), today);
  assert.ok(!selectDue().includes(scoped.chargeScheduleId));
  assert.ok(selectDue().includes(independent.chargeScheduleId));
  const mixed = rpc(service, run(today, "closing-workspace-mixed-batch", scoped, independent));
  assert.equal(mixed.generatedCount, 1);
  assert.equal(mixed.deferredClosureSchedules, 1);
  assert.equal(sql(`select organization_id from public.charges where id=${quote(mixed.chargeIds[0])};`), other.organizationId);
  assertScopedHistory();

  sql(changeStatus("active"));
  const reopened = rpc(service, deferredRun);
  assert.equal(reopened.generatedCount, 1);
  assert.equal(reopened.replayed, false);
  assert.equal(rpc(service, deferredRun).replayed, true);

  const generationFirst = session(connect(database));
  const waitingClose = session(connect(database));
  const eligibleRun = run(today, "generation-first-snapshot", sibling);
  try {
    const [worker, closer] = await Promise.all([generationFirst.start("set role service_role;"), waitingClose.start()]);
    generationFirst.send(`select 'RESULT:' || public.${eligibleRun}::text;`);
    const generated = JSON.parse((await generationFirst.until(/RESULT:(\{[^\n]+\})/))[1]);
    assert.equal(generated.generatedCount, 1);
    waitingClose.send(`${changeStatus("closed")} select 'CLOSE_SET';`);
    await assertWaiting(worker, closer);
    generationFirst.send("commit; select 'GENERATION_COMMITTED';");
    await generationFirst.until(/GENERATION_COMMITTED/);
    await waitingClose.until(/CLOSE_SET/);
    waitingClose.send("commit; select 'CLOSED_COMMITTED';");
    await waitingClose.until(/CLOSED_COMMITTED/);
    assert.deepEqual(rpc(service, eligibleRun), { ...generated, replayed: true });
  } finally {
    waitingClose.close();
    generationFirst.close();
  }

  assertScopedHistory();
  const afterClose = rpc(service, run(nextWeek, "closed-workspace-next-week", scoped, sibling));
  assert.equal(afterClose.generatedCount, 0);
  assert.equal(afterClose.deferredClosureSchedules, 2);
  const unbalanced = sql(`select count(*) from (
    select journal_transaction_id from public.journal_entries group by journal_transaction_id having sum(debit_minor-credit_minor)<>0
  ) invalid;`);
  assert.equal(unbalanced, "0");
  sql(changeStatus("suspended"));
  assert.throws(() => rpc(reader, scopedExport(closing.org)), /OPERATOR_FINANCE_DENIED/);
  console.log(JSON.stringify({ postgres, migrations, closingFirstDeferred: true, generationFirstSerialized: true,
    reopensSameBatch: true, unrelatedWorkspacePosted: true, exactClosedHistory: true, scopedHistoricalExport: true,
    mfaAndSuspensionPreserved: true, unbalancedJournals: 0 }));
});
