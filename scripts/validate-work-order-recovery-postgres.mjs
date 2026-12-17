import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_work_order_recovery_fixture";

function session(connect, user) {
  const child = connect(database);
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  child.stdin.on("error", () => {});
  const send = (statement) => child.stdin.write(`${statement}\n`);
  send(`set role authenticated; set request.jwt.claim.sub=${quote(user.id)}; set request.jwt.claim.aal='aal2';
    begin; set local statement_timeout='10s'; select 'PID:'||pg_backend_pid();`);
  return {
    send,
    async until(pattern) {
      for (let poll = 0; poll < 300; poll += 1) {
        const match = output.match(pattern);
        if (match) return match[1];
        if (child.exitCode !== null) break;
        await pause(25);
      }
      throw new Error(`Estimate race did not report ${pattern}. ${output} ${errors}`);
    },
    close: () => child.stdin.end("rollback;\n\\q\n"),
  };
}

async function commitCompetingEstimate(connect, sql, user, first, second) {
  const leading = session(connect, user);
  const waiting = session(connect, user);
  try {
    const [leadPid, waitPid] = (await Promise.all([leading.until(/PID:(\d+)/), waiting.until(/PID:(\d+)/)])).map(Number);
    leading.send(`select 'FIRST:'||public.${first}::text;`);
    const committed = JSON.parse(await leading.until(/FIRST:(\{[^\n]+\})/));
    waiting.send(`do $race$ begin perform public.${second}; perform set_config('fixture.estimate_race','unexpected success',true);
      exception when others then perform set_config('fixture.estimate_race',sqlerrm,true); end; $race$;
      select 'SECOND:'||current_setting('fixture.estimate_race');`);
    let blocked = false;
    for (let poll = 0; poll < 75 && !blocked; poll += 1) {
      blocked = sql(`select ${leadPid}=any(pg_blocking_pids(${waitPid}));`) === "t";
      if (!blocked) await pause(25);
    }
    assert.equal(blocked, true, "Concurrent estimate did not wait for the first writer in PostgreSQL.");
    leading.send("commit;");
    assert.equal(await waiting.until(/SECOND:([^\n]+)/), "WORK_ORDER_VERSION_CONFLICT");
    return committed;
  } finally {
    leading.close();
    waiting.close();
  }
}

await withLocalPostgres(async ({ connect, psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, org, property, admin, predecessor, successor, ownerA, ownerB,
    resident, owners, previousStaff, nextStaff, createOrder, transition } = prepareMaintenancePostgresFixture(psql, database);
  const estimate = 140000;
  const revisedEstimate = 125000;
  const revised = 131000;
  const requestedAt = Date.now();
  const preferredTimes = [48, 72].map((hours) => ({
    start: new Date(requestedAt + hours * 3_600_000).toISOString(),
    end: new Date(requestedAt + (hours + 1) * 3_600_000).toISOString(),
  }));
  const fixture = createOrder(predecessor, "visit recovery", estimate, preferredTimes);
  const order = quote(fixture.workOrderId);
  const request = quote(fixture.requestId);
  const ownerAPortal = quote(owners[0].ownerEntityId);
  const approvals = (who = admin) => command(who, `get_operator_work_order_approvals(${org},${order},null,25)`).items;
  const approval = (who, id) => command(who, `get_owner_approval_detail(${quote(id)})`).items[0];
  const details = (who = admin) => command(who, `get_operator_maintenance_detail(${org},${request})`).items;
  const detail = (who = admin) => details(who)[0].workOrder;
  const decide = (who, row, decision, reason, operation = randomUUID()) => command(who,
    `respond_to_owner_approval(${quote(row.approvalRequestId)},${quote(decision)},${quote(reason)},${row.version},${quote(operation)})`);
  const visit = (who, version, action, note, operation = randomUUID(), window = "null,null") => command(who,
    `record_work_order_visit_change(${org},${order},${version},${quote(operation)},${quote(action)},${quote(note)},${window})`);
  const history = (who = admin) => command(who, `get_operator_work_order_visit_history(${org},${order},null)`);
  const residentVisit = () => command(resident, `get_resident_work_order_visit_update(${request})`);
  const reviewCost = (who, version, operation = randomUUID()) => command(who,
    `request_work_order_cost_approval(${org},${order},${revised},'USD',${version},'Revised quote and invoice matched',${quote(operation)})`);
  const estimateCommand = (version, operation = randomUUID(), amount = revisedEstimate, currency = "USD") =>
    `request_work_order_estimate_approval(${org},${order},${amount},${quote(currency)},${version},'Revised vendor quote',${quote(operation)})`;
  const requestEstimate = (who, ...args) => command(who, estimateCommand(...args));

  assert.equal(details(predecessor)[0].propertyTimeZone, "America/New_York");
  const queue = command(predecessor, `get_operator_maintenance_page(${org},'open',null,25)`).items;
  assert.equal(queue.find((item) => item.maintenanceRequestId === fixture.requestId)?.propertyTimeZone, "America/New_York");
  assert.deepEqual(details(successor), []);
  const residentDetail = (who = resident) => command(who, `get_resident_maintenance_detail(${request})`);
  const residentRequest = residentDetail().items[0];
  assert.equal(residentRequest.propertyTimeZone, "America/New_York");
  assert.deepEqual(residentRequest.preferredTimes, preferredTimes);
  assert.equal(command(resident, "get_resident_maintenance_page('open',null,25)").items.find((item) =>
    item.maintenanceRequestId === fixture.requestId)?.propertyTimeZone, "America/New_York");
  const deniedDetail = { items: [], scheduledVisit: null, latestVisitUpdate: null };
  assert.deepEqual(residentDetail(ownerA), deniedDetail);
  assert.deepEqual(residentDetail(successor), deniedDetail);

  const initial = approvals(predecessor);
  assert.equal(initial.length, 2);
  assert.ok(initial.every((row) => row.status === "pending" && row.amountMinor === estimate && row.approvalType === "work_order_estimate"));
  const initialA = initial.find((row) => row.ownerEntityId === owners[0].ownerEntityId);
  const initialB = initial.find((row) => row.ownerEntityId === owners[1].ownerEntityId);
  assert.equal(approval(ownerB, initialA.approvalRequestId), undefined);
  const rejectionKey = randomUUID();
  const reject = () => decide(ownerA, initialA, "rejected", "Revise the proposed valve and rate", rejectionKey);
  const rejected = reject();
  assert.deepEqual(reject(), rejected);
  assert.equal(rejected.decision, "rejected");
  const rejectedEstimate = approval(ownerA, initialA.approvalRequestId);
  assert.equal(rejectedEstimate.status, "rejected");
  assert.equal(rejectedEstimate.reason, "Revise the proposed valve and rate");
  assert.equal(approval(ownerB, initialB.approvalRequestId).status, "canceled");

  // Actual cost review remains separately gated before completion.
  assert.throws(() => reviewCost(admin, rejected.workOrderVersion), /WORK_ORDER_COST_REVIEW_UNAVAILABLE/);
  const accepted = transition(predecessor, fixture.workOrderId, rejected.workOrderVersion, "accept");
  const scheduled = transition(predecessor, fixture.workOrderId, accepted.version, "schedule");
  const missedSchedule = detail();
  assert.ok(missedSchedule.scheduledStart && missedSchedule.scheduledEnd);
  const initialVisit = residentDetail();
  assert.deepEqual(initialVisit.scheduledVisit, { start: missedSchedule.scheduledStart, end: missedSchedule.scheduledEnd });
  assert.equal(initialVisit.latestVisitUpdate, null);
  assert.deepEqual(residentDetail(ownerA), deniedDetail);
  assert.deepEqual(residentDetail(successor), deniedDetail);
  const missedNote = "Vendor did not attend the confirmed window";
  const missedKey = randomUUID();
  const noShow = visit(predecessor, scheduled.version, "no_show", missedNote, missedKey);
  assert.equal(noShow.status, "accepted");
  assert.deepEqual(visit(predecessor, scheduled.version, "no_show", missedNote, missedKey), { ...noShow, replayed: true });
  assert.equal(detail().scheduledStart, null);
  assert.equal(detail().ownerApprovalStatus, "rejected");
  assert.equal(history().events[0].previousStart, missedSchedule.scheduledStart);
  assert.equal(history().events[0].previousEnd, missedSchedule.scheduledEnd);
  assert.equal(residentVisit().action, "no_show");
  assert.equal(residentDetail().scheduledVisit, null);
  assert.deepEqual(residentDetail().latestVisitUpdate, residentVisit());

  const rescheduled = visit(predecessor, noShow.version, "reschedule", "Vendor confirmed a replacement window", randomUUID(),
    "now()+interval '1 day',now()+interval '25 hours'");
  assert.equal(rescheduled.status, "scheduled");
  const newVisit = residentDetail();
  assert.deepEqual(newVisit.scheduledVisit, { start: newVisit.latestVisitUpdate.scheduledStart, end: newVisit.latestVisitUpdate.scheduledEnd });
  assert.throws(() => visit(predecessor, rescheduled.version, "no_show", "The future visit cannot have been missed yet"),
    /WORK_ORDER_NO_SHOW_UNAVAILABLE/);
  const newEstimateKey = randomUUID();
  assert.throws(() => requestEstimate(successor, rescheduled.version), /WORK_ORDER_NOT_FOUND/);
  assert.throws(() => requestEstimate(predecessor, noShow.version), /WORK_ORDER_VERSION_CONFLICT/);
  assert.throws(() => requestEstimate(predecessor, rescheduled.version, randomUUID(), revisedEstimate, "CAD"), /WORK_ORDER_COST_CURRENCY_MISMATCH/);
  const estimateReview = await commitCompetingEstimate(connect, sql, predecessor, estimateCommand(rescheduled.version, newEstimateKey),
    estimateCommand(rescheduled.version, randomUUID(), revisedEstimate + 100));
  assert.deepEqual(requestEstimate(predecessor, rescheduled.version, newEstimateKey), estimateReview);
  assert.throws(() => requestEstimate(predecessor, rescheduled.version, newEstimateKey, revisedEstimate + 100), /IDEMPOTENCY_CONFLICT/);
  assert.equal(estimateReview.approvalStatus, "pending");
  assert.equal(detail().estimatedCostMinor, revisedEstimate);
  assert.equal(detail().actualCostMinor, null);
  assert.equal(detail().status, "scheduled");
  const estimateRows = approvals().filter((row) => row.status === "pending");
  assert.equal(estimateRows.length, 2);
  assert.ok(estimateRows.every((row) => row.approvalType === "work_order_estimate" && row.amountMinor === revisedEstimate));
  const estimateA = estimateRows.find((row) => row.ownerEntityId === owners[0].ownerEntityId);
  const estimateB = estimateRows.find((row) => row.ownerEntityId === owners[1].ownerEntityId);
  assert.equal(decide(ownerA, estimateA, "approved", "Approved the revised estimate").workOrderStatus, "scheduled");
  const approvedEstimate = decide(ownerB, estimateB, "approved", "Approved the revised estimate");
  assert.equal(approvedEstimate.workOrderStatus, "scheduled");
  assert.equal(detail().ownerApprovalStatus, "approved");
  assert.equal(requestEstimate(predecessor, approvedEstimate.workOrderVersion).approvalRound, estimateReview.approvalRound);
  const started = transition(predecessor, fixture.workOrderId, approvedEstimate.workOrderVersion, "start");
  assert.equal(residentDetail().scheduledVisit, null);
  assert.deepEqual(residentDetail().latestVisitUpdate, newVisit.latestVisitUpdate);
  assert.throws(() => requestEstimate(predecessor, started.version), /WORK_ORDER_ESTIMATE_REVIEW_UNAVAILABLE/);
  const waitingNote = "Private vendor explanation for part delay";
  const waiting = visit(predecessor, started.version, "parts_delay", waitingNote);
  assert.equal(waiting.status, "in_progress");
  assert.deepEqual(history().availableActions, ["resume_after_parts"]);
  assert.equal(history().events[0].reason, waitingNote);
  assert.equal(residentVisit().action, "parts_delay");
  assert.deepEqual(Object.keys(residentVisit()).sort(), ["action", "recordedAt", "scheduledEnd", "scheduledStart"]);

  command(admin, `replace_staff_property_scopes(${quote(nextStaff.membershipId)},array[${property}]::uuid[],
    ${nextStaff.version},'Successor covers the vendor recovery',${quote(randomUUID())})`);
  command(admin, `revoke_staff_membership(${quote(previousStaff.membershipId)},${previousStaff.version},
    'Former staff membership ended',${quote(randomUUID())})`);
  assert.throws(() => visit(predecessor, waiting.version, "resume_after_parts", "Revoked staff attempted resume"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => visit(predecessor, scheduled.version, "no_show", missedNote, missedKey), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => requestEstimate(predecessor, rescheduled.version, newEstimateKey), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => history(predecessor), /ORGANIZATION_SCOPE_DENIED/);
  assert.equal(history(successor).latestAction, "parts_delay");
  const resumed = visit(successor, waiting.version, "resume_after_parts", "The required part arrived and work resumed");
  assert.equal(resumed.status, "in_progress");
  assert.equal(residentVisit().action, "resume_after_parts");
  assert.deepEqual(history(successor).events.map((event) => event.action), ["resume_after_parts", "parts_delay", "reschedule", "no_show"]);
  const review = transition(successor, fixture.workOrderId, resumed.version, "complete", estimate);
  assert.equal(review.status, "awaiting_approval");
  assert.equal(detail().ownerApprovalStatus, "pending");
  assert.ok(approvals().filter((row) => row.status === "pending")
    .every((row) => row.approvalType === "work_order_actual_cost" && row.amountMinor === estimate));
  assert.throws(() => reviewCost(predecessor, review.version), /PROPERTY_SCOPE_DENIED/);
  assert.throws(() => reviewCost(successor, resumed.version), /WORK_ORDER_VERSION_CONFLICT/);
  const reviewKey = randomUUID();
  const revisedReview = reviewCost(successor, review.version, reviewKey);
  assert.deepEqual(reviewCost(successor, review.version, reviewKey), revisedReview);
  assert.equal(revisedReview.approvalStatus, "pending");
  assert.equal(revisedReview.amountMinor, revised);
  assert.equal(detail().estimatedCostMinor, revisedEstimate);
  assert.equal(detail().actualCostMinor, revised);
  const revisedRows = approvals(successor).filter((row) => row.status === "pending");
  assert.equal(revisedRows.length, 2);
  assert.ok(revisedRows.every((row) => row.amountMinor === revised && !initial.some((first) => first.approvalRequestId === row.approvalRequestId)));
  const reviseA = revisedRows.find((row) => row.ownerEntityId === owners[0].ownerEntityId);
  const reviseB = revisedRows.find((row) => row.ownerEntityId === owners[1].ownerEntityId);
  assert.equal(decide(ownerA, reviseA, "approved", "Approved the revised cost").workOrderStatus, "awaiting_approval");
  const finalApproval = decide(ownerB, reviseB, "approved", "Approved the revised cost");
  assert.equal(finalApproval.workOrderStatus, "completed");
  assert.equal(transition(successor, fixture.workOrderId, finalApproval.workOrderVersion, "close").status, "closed");
  assert.equal(approval(ownerA, initialA.approvalRequestId).decidedAt, rejectedEstimate.decidedAt);
  assert.equal(approval(ownerA, initialA.approvalRequestId).reason, rejectedEstimate.reason);
  assert.deepEqual(approvals(successor).map((row) => row.status).sort(),
    ["approved", "approved", "approved", "approved", "canceled", "canceled", "canceled", "rejected"]);

  const trace = JSON.parse(sql(`select jsonb_build_object(
    'visitAudits',(select count(*) from audit.audit_events where resource_id=${order} and action_code='work_order.visit_recorded'),
    'visitOutbox',(select count(*) from private.outbox_events where aggregate_id=${order} and event_type='work_order.visit_recorded'),
    'estimateAudits',(select count(*) from audit.audit_events where resource_id=${order} and action_code='work_order.estimate_revised'),
    'estimateOutbox',(select count(*) from private.outbox_events where aggregate_id=${order} and event_type='owner_approval.requested'
      and payload->>'approvalType'='work_order_estimate'),
    'postedCosts',(select count(*) from public.journal_transactions where organization_id=${org} and source_id=${order} and source_type='work_order'),
    'approvalRounds',(select count(distinct approval_round) from public.owner_approval_requests where work_order_id=${order}),
    'exactRejections',(select count(*) from public.owner_approval_requests where work_order_id=${order}
      and owner_entity_id=${ownerAPortal} and status='rejected'));`));
  assert.deepEqual(trace, { visitAudits: 4, visitOutbox: 4, estimateAudits: 1, estimateOutbox: 2,
    postedCosts: 0, approvalRounds: 4, exactRejections: 1 });
  console.log(JSON.stringify({ postgres, migrations, estimateRejection: true, revisedPostWorkCostApproved: true,
    vendorNoShowRecovered: true, partsDelayResumedBySuccessor: true, revokedStaffDenied: true, residentUpdateRedacted: true,
    residentPropertyTimeZone: residentRequest.propertyTimeZone, preferredWindows: residentRequest.preferredTimes.length,
    residentDetailUnrelatedRolesDenied: true, residentInitialScheduleBeforeEvent: true,
    residentScheduledWindowClearsAfterNoShowAndStart: true, latestVisitUpdateOnSameDetail: true,
    noFinancialPosting: true, preWorkRevisedEstimateApproved: true, concurrentStaleEstimateDenied: true,
    approvalRounds: trace.approvalRounds }));
});
