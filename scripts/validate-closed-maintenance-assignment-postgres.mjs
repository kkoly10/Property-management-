import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_closed_maintenance_assignment";
const key = () => quote(randomUUID());
const actor = (user) => `set local role authenticated; set local request.jwt.claim.sub=${quote(user.id)};
  set local request.jwt.claim.aal='aal2';`;

function startSession(connect, isolation = "read committed") {
  const connection = connect(database);
  let output = "";
  let errors = "";
  connection.stdout.on("data", (chunk) => { output += chunk; });
  connection.stderr.on("data", (chunk) => { errors += chunk; });
  connection.stdin.on("error", () => {});
  const send = (sql) => connection.stdin.write(`${sql}\n`);
  send(`begin isolation level ${isolation}; set local statement_timeout='12s'; select 'PID:'||pg_backend_pid();`);
  return {
    send,
    async until(pattern) {
      for (let attempt = 0; attempt < 240; attempt += 1) {
        const match = output.match(pattern);
        if (match) return match[1];
        if (connection.exitCode !== null) break;
        await sleep(25);
      }
      throw new Error(`Expected ${pattern} from a disposable PostgreSQL session. ${output} ${errors}`);
    },
    close() { connection.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const { selected } = schemaMigrationPlan();
  const index = selected.findIndex(({ version }) => version === "20261204022270");
  assert.ok(index > 0, "The terminal maintenance assignment migration is missing.");
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[index - 1].version } });
  const run = (query) => psql(database, query, { script: true });
  const marker = (org) => JSON.parse(run(`select jsonb_agg(to_jsonb(a)-'organization_id')
    from private.workspace_work_admission a where a.organization_id=${org};`));
  const setStatus = (org, status) => `update public.organizations set status=${quote(status)} where id=${org}`;
  const denyClosed = /WORKSPACE_NEW_WORK_UNAVAILABLE/;

  function seed(label) {
    const identities = ["admin", "operator", "outside", "owner-a", "owner-b", "resident"].map((role) => ({
      id: randomUUID(), email: `${label}-${role}@closed-work-fixture.example.invalid`,
    }));
    run(`insert into auth.users(id,email,email_confirmed_at) values ${identities.map(({ id, email }) =>
      `(${quote(id)},${quote(email)},now())`).join(",")};`);
    const { actor: scopedSql, command, org, property, episode, admin, predecessor, successor, resident } =
      prepareMaintenancePostgresFixture(psql, database, identities);
    const readiness = () => command(admin, `get_organization_closure_readiness(${org})`);
    const submit = (title) => `submit_maintenance_request(${quote(episode.tenancyId)},'plumbing',${quote(title)},
      'Synthetic maintenance history for the final workspace assignment boundary.','high',null,'[]'::jsonb,array[]::uuid[],${key()})`;
    const report = (title) => command(resident, submit(title)).maintenanceRequestId;
    const assign = (request, operationId = key(), scope = "Synthetic in-house repair") =>
      `create_and_assign_work_order(${org},${quote(request)},null,${quote(scope)},null,null,null,null,false,null,${operationId})`;
    const cancel = (workOrder) => {
      const version = run(`select version from public.work_orders where id=${quote(workOrder)};`);
      assert.equal(command(predecessor, `transition_work_order(${quote(workOrder)},${version},'cancel',
        'Synthetic cancellation retained in history',null,null,null,null,null,${key()})`).status, "canceled");
    };
    const canceledCase = (title) => {
      const request = report(title);
      const operation = key();
      const call = assign(request, operation);
      const original = command(predecessor, call);
      cancel(original.workOrderId);
      return { request, original, call, operation };
    };
    const handbackAndPause = () => {
      const returnDate = run("select (now() at time zone 'America/New_York')::date::text;");
      assert.equal(command(admin, `transition_tenancy_closeout(${org},${quote(episode.tenancyId)},'record_return',0,
        ${quote(returnDate)},true,${key()})`).state, "returned");
      const requested = command(admin, `record_workspace_closure_action(${org},null,0,'request',${key()})`);
      const reviewed = command(admin, `record_workspace_closure_action(${org},${quote(requested.caseId)},${requested.caseVersion},'review',${key()})`);
      assert.equal(command(admin, `record_workspace_intake_action(${org},0,${quote(reviewed.caseId)},${reviewed.caseVersion},
        'pause',${key()},true)`).organizationStatus, "closing");
    };
    return { org, property, scopedSql, command, admin, predecessor, successor, resident, readiness, submit, report, assign, cancel,
      canceledCase, handbackAndPause };
  }

  const archived = seed("archived");
  const prior = archived.canceledCase("Retained repair before final closure");
  archived.handbackAndPause();
  assert.equal(archived.readiness().counts.openMaintenanceRequests, 0);
  // A disposable status update stands in for the final command, which is deliberately absent.
  run(`${setStatus(archived.org, "closed")};`);
  assert.deepEqual(marker(archived.org), [{ allows_new_work: false }]);
  const history = () => ({
    operator: archived.command(archived.predecessor, `get_operator_maintenance_detail(${archived.org},${quote(prior.request)})`),
    resident: archived.command(archived.resident, `get_resident_maintenance_detail(${quote(prior.request)})`),
    order: JSON.parse(archived.scopedSql(archived.predecessor, `select jsonb_build_object('id',id,'status',status,
      'reason',canceled_reason,'updatedAt',updated_at) from public.work_orders where id=${quote(prior.original.workOrderId)};`)),
  });
  const historical = history();
  assert.equal(historical.operator.items[0].status, "canceled");
  assert.equal(historical.operator.items[0].canAssignWorkOrder, undefined);
  assert.equal(historical.order.id, prior.original.workOrderId);
  assert.equal(historical.order.status, "canceled");
  assert.equal(historical.resident.items[0].residentVisibleStatus, "canceled");

  run(selected[index].sql);
  assert.deepEqual(marker(archived.org), [{ allows_new_work: false, is_closed: true }]);
  const failedOperation = key();
  assert.throws(() => archived.command(archived.predecessor, archived.assign(prior.request, failedOperation)), denyClosed);
  assert.throws(() => archived.command(archived.successor, archived.assign(prior.request)), /PROPERTY_SCOPE_DENIED/);
  assert.throws(() => archived.command(archived.resident, archived.submit("New report after actual tenancy handback")), /TENANCY_NOT_ACTIVE/);
  assert.deepEqual(archived.command(archived.predecessor, prior.call), prior.original);
  assert.throws(() => archived.command(archived.predecessor, archived.assign(prior.request, prior.operation, "Changed scope")), /IDEMPOTENCY_CONFLICT/);
  assert.throws(() => run(`insert into public.work_orders(organization_id,maintenance_request_id,property_id,public_reference,scope)
    values(${archived.org},${quote(prior.request)},${archived.property},'WO-SYNTHETIC-RAW','Synthetic direct insertion');`), denyClosed);
  assert.equal(run(`select count(*) from private.idempotency_records
    where organization_id=${archived.org} and idempotency_key=${failedOperation};`), "0");
  assert.deepEqual(history(), { ...historical, operator: { items: [{ ...historical.operator.items[0], canAssignWorkOrder: false }] } });
  assert.deepEqual(archived.command(archived.successor, `get_operator_maintenance_detail(${archived.org},${quote(prior.request)})`), { items: [] });
  assert.equal(archived.readiness().counts.openWorkOrders, 0);

  const current = seed("concurrent");
  assert.deepEqual(marker(current.org), [{ allows_new_work: true, is_closed: false }]);
  const continuing = current.report("Existing request needing work during closing");
  const assignmentFirst = current.canceledCase("Replacement order starts first");
  const closureFirst = current.canceledCase("Workspace status wins at read committed");
  const snapshotFirst = current.canceledCase("Stale workspace snapshot cannot reopen canceled repair");
  current.handbackAndPause();
  assert.deepEqual(marker(current.org), [{ allows_new_work: false, is_closed: false }]);
  const reopening = () => current.command(current.predecessor,
    `get_operator_maintenance_detail(${current.org},${quote(snapshotFirst.request)})`).items[0].canAssignWorkOrder;
  assert.equal(reopening(), true);
  assert.equal(current.readiness().counts.openMaintenanceRequests, 1);
  const continued = current.command(current.predecessor, current.assign(continuing));
  current.cancel(continued.workOrderId);
  assert.equal(current.readiness().counts.openMaintenanceRequests, 0);

  async function assertWaiting(waiting, leading) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (run(`select ${leading}=any(pg_blocking_pids(${waiting}));`) === "t") return;
      await sleep(25);
    }
    throw new Error("Expected the assignment and closing transactions to serialize on the admission marker.");
  }

  const assigning = startSession(connect);
  const observing = startSession(connect);
  try {
    const assigningPid = Number(await assigning.until(/PID:(\d+)/));
    const observingPid = Number(await observing.until(/PID:(\d+)/));
    assigning.send(`${actor(current.predecessor)} select 'ORDER:'||public.${current.assign(assignmentFirst.request)}::text;`);
    const admitted = JSON.parse(await assigning.until(/ORDER:(\{[^\n]+\})/));
    // This is the future final command's lock order. The fixture only reads blockers here.
    observing.send(`select 1 from public.organizations where id=${current.org} for no key update;
      select 1 from private.workspace_work_admission where organization_id=${current.org} for update;
      ${actor(current.admin)} select 'BLOCKERS:'||(public.get_organization_closure_readiness(${current.org})->'counts')::text;`);
    await assertWaiting(observingPid, assigningPid);
    assigning.send("commit;");
    const blockers = JSON.parse(await observing.until(/BLOCKERS:(\{[^\n]+\})/));
    assert.equal(blockers.openMaintenanceRequests, 1);
    assert.equal(blockers.openWorkOrders, 1);
    observing.send("rollback; select 'GATE:released';");
    await observing.until(/GATE:(released)/);
    current.cancel(admitted.workOrderId);
  } finally {
    assigning.close();
    observing.close();
  }

  async function assertClosureWins(target, isolation, expected) {
    const closing = startSession(connect);
    const waiting = startSession(connect, isolation);
    try {
      const closingPid = Number(await closing.until(/PID:(\d+)/));
      const waitingPid = Number(await waiting.until(/PID:(\d+)/));
      waiting.send(`${actor(current.predecessor)} select 'OLD:'||
        (public.get_operator_maintenance_detail(${current.org},${quote(target.request)})->'items'->0->>'status');`);
      assert.equal(await waiting.until(/OLD:(\w+)/), "canceled");
      closing.send(`${setStatus(current.org, "closed")}; select 'STATUS:locked';`);
      await closing.until(/STATUS:(locked)/);
      waiting.send(`do $fixture$ begin
        perform public.${current.assign(target.request)};
        perform set_config('fixture.assignment_result','unexpected success',true);
        exception when others then perform set_config('fixture.assignment_result',sqlstate||':'||sqlerrm,true);
        end $fixture$; select 'RESULT:'||current_setting('fixture.assignment_result');`);
      await assertWaiting(waitingPid, closingPid);
      closing.send("commit;");
      assert.match(await waiting.until(/RESULT:([^\n]+)/), expected);
    } finally {
      waiting.close();
      closing.close();
    }
  }

  await assertClosureWins(closureFirst, "read committed", /^23514:WORKSPACE_NEW_WORK_UNAVAILABLE$/);
  assert.deepEqual(marker(current.org), [{ allows_new_work: false, is_closed: true }]);
  run(`${setStatus(current.org, "closing")};`);
  assert.deepEqual(marker(current.org), [{ allows_new_work: false, is_closed: false }]);
  await assertClosureWins(snapshotFirst, "repeatable read", /^40001:could not serialize access due to concurrent update$/);
  assert.equal(reopening(), false);
  assert.equal(current.readiness().organizationStatus, "closed");
  assert.equal(current.readiness().counts.openMaintenanceRequests, 0);
  assert.equal(current.readiness().counts.openWorkOrders, 0);
  assert.deepEqual(current.command(current.predecessor, snapshotFirst.call), snapshotFirst.original);

  console.log(JSON.stringify({ postgres, baseline, migration: selected[index].file, markerBackfilled: true,
    existingRequestResolvedDuringClosing: true, earlierAssignmentVisibleToFinalGate: true,
    closedStateDeniesFreshAssignment: true, staleSnapshotDenied: true, historicalReadsAndReplay: true }));
});
