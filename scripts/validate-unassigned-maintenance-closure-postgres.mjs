import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_maintenance_disposition_fixture";

function startSession(connect, actor, isolation = "read committed") {
  const child = connect(database);
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  child.stdin.on("error", () => {});
  const send = (statement) => child.stdin.write(`${statement}\n`);
  if (actor) send(`set role authenticated; set request.jwt.claim.sub=${quote(actor.id)}; set request.jwt.claim.aal='aal2';`);
  send(`begin isolation level ${isolation}; set local statement_timeout='8s'; select 'PID:'||pg_backend_pid();`);
  return {
    send,
    async until(pattern) {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const match = output.match(pattern);
        if (match) return match[1];
        if (child.exitCode !== null) break;
        await pause(25);
      }
      throw new Error(`Expected ${pattern} from PostgreSQL session. ${output} ${errors}`);
    },
    close: () => child.stdin.end("rollback;\n\\q\n"),
  };
}

async function race(connect, sql, { actor, first, second, expected, requestId, direct = false }) {
  const leading = startSession(connect, direct ? null : actor);
  const waiting = startSession(connect, actor, direct ? "repeatable read" : "read committed");
  try {
    const [firstPid, secondPid] = (await Promise.all([leading.until(/PID:(\d+)/), waiting.until(/PID:(\d+)/)])).map(Number);
    if (direct) {
      waiting.send(`select 'SNAPSHOT:'||public.get_unassigned_maintenance_disposition(${requestId})::text;`);
      assert.equal(JSON.parse(await waiting.until(/SNAPSHOT:(\{[^\n]+\})/)).canClose, true);
    }
    leading.send(`${first}; select 'FIRST:ready';`);
    await leading.until(/FIRST:(ready)/);
    waiting.send(`do $race$ begin perform public.${second}; perform set_config('fixture.failure','unexpected success',true);
      exception when others then perform set_config('fixture.failure',sqlstate||':'||sqlerrm,true); end; $race$;
      select 'SECOND:'||current_setting('fixture.failure');`);
    let blocked = false;
    for (let attempt = 0; attempt < 100 && !blocked; attempt += 1) {
      blocked = sql(`select ${firstPid}=any(pg_blocking_pids(${secondPid}));`) === "t";
      if (!blocked) await pause(25);
    }
    assert.ok(blocked, "The second command must wait for the authoritative maintenance request row.");
    leading.send("commit;");
    assert.match(await waiting.until(/SECOND:([^\n]+)/), expected);
  } finally {
    leading.close();
    waiting.close();
  }
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, org, property, episode, admin, predecessor, successor, resident } = prepareMaintenancePostgresFixture(psql, database);
  const reason = "The duplicate record was confirmed against the original repair request.";
  const submit = (title) => command(resident, `submit_maintenance_request(${quote(episode.tenancyId)},'plumbing',${quote(title)},
    'Synthetic resident report retained in history.','high','Use the main entrance.','[]'::jsonb,array[]::uuid[],${quote(randomUUID())})`).maintenanceRequestId;
  const close = (request, { version = 1, key = randomUUID(), note = reason, confirmed = true } = {}) => `close_unassigned_maintenance_request(
    ${org},${quote(request)},${version},${quote(key)},'duplicate',${quote(note)},${confirmed})`;
  const assign = (request) => `create_and_assign_work_order(${org},${quote(request)},null,'Synthetic in-house repair',
    null,null,null,null,false,null,${quote(randomUUID())})`;
  const eligibility = (actor, request) => command(actor, `get_unassigned_maintenance_disposition(${org},${quote(request)})`);
  const residentItem = (request) => command(resident, `get_resident_maintenance_detail(${quote(request)})`).items[0];
  const readiness = () => command(admin, `get_organization_closure_readiness(${org})`).counts;

  const request = submit("Fixture duplicate maintenance case");
  const original = residentItem(request);
  const operationKey = randomUUID();
  const unconfirmed = close(request, { confirmed: false });
  const action = close(request, { key: operationKey, note: ` \n${reason} \t` });
  assert.deepEqual(eligibility(predecessor, request), { canClose: true, receipt: null, version: 1 });
  assert.equal(eligibility(successor, request), null);
  assert.throws(() => command(successor, action), /MAINTENANCE_REQUEST_NOT_FOUND/);
  assert.throws(() => command(resident, action), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => command(predecessor, unconfirmed), /INVALID_MAINTENANCE_DISPOSITION/);
  assert.throws(() => command(predecessor, close(request, { note: "\n\t\t" })), /INVALID_MAINTENANCE_DISPOSITION/);
  assert.throws(() => command(predecessor, close(request, { version: 2 })), /MAINTENANCE_REQUEST_VERSION_CHANGED/);
  assert.throws(() => command(predecessor, close(request).replace(org, quote(randomUUID()))), /ORGANIZATION_SCOPE_DENIED/);
  const auditor = { id: randomUUID() };
  sql(`insert into auth.users(id,email) values(${quote(auditor.id)},'disposition-auditor@example.invalid');
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${org},${quote(auditor.id)},'read_only_auditor','active');`);
  assert.deepEqual(eligibility(auditor, request), { canClose: false, receipt: null, version: 1 });
  assert.throws(() => command(auditor, action), /MAINTENANCE_REQUEST_NOT_FOUND/);
  const reviewCase = command(admin, `record_workspace_closure_action(${org},null,0,'request',${quote(randomUUID())})`);

  // Existing resident reports and authorized resolution both remain available during closing.
  sql(`update public.organizations set status='closing' where id=${org};`);
  assert.equal(residentItem(submit("Fixture new request during closure")).residentVisibleStatus, "submitted");
  const before = readiness();
  command(admin, `record_workspace_closure_action(${org},${quote(reviewCase.caseId)},${reviewCase.caseVersion},'review',${quote(randomUUID())})`);
  const receipt = command(predecessor, action);
  assert.equal(receipt.requestId, request);
  assert.equal(receipt.status, "closed");
  assert.equal(receipt.version, 2);
  assert.equal(receipt.disposition, "duplicate");
  assert.deepEqual(command(predecessor, close(request, { key: operationKey })), receipt);
  assert.throws(() => command(predecessor, close(request, { key: operationKey, note: "A different reason." })), /IDEMPOTENCY_CONFLICT/);
  assert.deepEqual(eligibility(predecessor, request), {
    canClose: false, version: 2, receipt: { disposition: "duplicate", reason, recordedAt: receipt.recordedAt },
  });
  assert.deepEqual(eligibility(auditor, request), {
    canClose: false, version: 2, receipt: { disposition: "duplicate", reason: null, recordedAt: receipt.recordedAt },
  });
  assert.deepEqual(readiness(), { ...before, openMaintenanceRequests: before.openMaintenanceRequests - 1 });
  assert.deepEqual(command(admin, `get_workspace_closure_review(${org})`).case.reviewedReadiness.readiness.counts, before);
  assert.deepEqual(residentItem(request), { ...original, residentVisibleStatus: "closed", closedAt: receipt.recordedAt });
  assert.ok(command(resident, "get_resident_maintenance_page('history',null,25)").items
    .some((item) => item.maintenanceRequestId === request && item.residentVisibleStatus === "closed"));
  assert.deepEqual(command(resident, "get_resident_maintenance_workspace()").items
    .find((item) => item.maintenanceRequestId === request), residentItem(request));
  assert.equal(sql(`select count(*) from public.work_orders where maintenance_request_id=${quote(request)};`), "0");
  assert.equal(sql(`select count(*) from audit.audit_events where organization_id=${org}
    and resource_id=${quote(request)} and action_code='maintenance_request.closed_without_work_order'
    and not (after_data ? 'reason');`), "1");
  assert.equal(sql(`select count(*) from private.outbox_events where organization_id=${org}
    and aggregate_id=${quote(request)} and event_type='maintenance_request.closed_without_work_order'
    and not (payload ?| array['reason','disposition']);`), "1");

  const closeFirst = submit("Fixture close wins row race");
  await race(connect, sql, { actor: predecessor, first: `select public.${close(closeFirst)}`, second: assign(closeFirst),
    expected: /^23514:MAINTENANCE_REQUEST_NOT_ELIGIBLE$/ });

  const assignFirst = submit("Fixture order wins row race");
  await race(connect, sql, { actor: predecessor, first: `select public.${assign(assignFirst)}`, second: close(assignFirst),
    expected: /^55000:MAINTENANCE_DISPOSITION_UNAVAILABLE$/ });
  const { workOrder } = command(predecessor, `get_operator_maintenance_detail(${org},${quote(assignFirst)})`).items[0];
  assert.equal(workOrder.status, "draft");
  const canceled = command(predecessor, `transition_work_order(${quote(workOrder.workOrderId)},${workOrder.version},'cancel',
    'Synthetic work order cancellation',null,null,null,null,null,${quote(randomUUID())})`);
  assert.equal(canceled.status, "canceled");
  const historical = eligibility(predecessor, assignFirst);
  assert.equal(historical.canClose, false);
  assert.throws(() => command(predecessor, close(assignFirst, { version: historical.version })), /MAINTENANCE_DISPOSITION_UNAVAILABLE/);

  const rawFirst = submit("Fixture stale raw insert race");
  await race(connect, sql, { actor: predecessor,
    first: `insert into public.work_orders(organization_id,maintenance_request_id,property_id,public_reference,scope)
      values (${org},${quote(rawFirst)},${property},'WO-FIXTURE-RAW','Synthetic direct work order')`,
    second: close(rawFirst), expected: /^40001:could not serialize access due to concurrent update$/,
    requestId: `${org},${quote(rawFirst)}`, direct: true });
  assert.equal(eligibility(predecessor, rawFirst).canClose, false);
  assert.throws(() => sql(`insert into public.work_orders(organization_id,maintenance_request_id,property_id,public_reference,scope)
    values(${org},${quote(closeFirst)},${property},'WO-FIXTURE-DENIED','Synthetic unauthorized order after closure');`), /MAINTENANCE_REQUEST_NOT_ELIGIBLE/);

  process.stdout.write(`${JSON.stringify({ postgres, migrations, scope: "maintenance-disposition", readinessDelta: -1,
    historicalReportRetained: true, exactReplay: true, twoOrderRace: true, staleTrustedWriter: true })}\n`);
});
