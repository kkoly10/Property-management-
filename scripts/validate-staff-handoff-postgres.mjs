import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_staff_handoff_fixture";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, book, property, primaryProperty, separateProperty, periodStart, periodEnd, admin,
    predecessor, successor, ownerA, ownerB, owners, previousStaff, nextStaff, createOrder, transition } =
    prepareMaintenancePostgresFixture(psql, database);

  function startReview(label, amount) {
    const order = createOrder(predecessor, label, amount);
    transition(predecessor, order.workOrderId, 1, "accept");
    transition(predecessor, order.workOrderId, 2, "schedule");
    transition(predecessor, order.workOrderId, 3, "start");
    assert.equal(transition(predecessor, order.workOrderId, 4, "complete", amount).status, "awaiting_approval");
    return { requestId: order.requestId, orderId: order.workOrderId, amount };
  }
  const approvalList = (who, order) => command(who, `get_operator_work_order_approvals(${org},${quote(order)},null,25)`).items;
  const ownerRead = (who, approval) => command(who, `get_owner_approval_detail(${quote(approval)})`).items;
  const decide = (who, row) => command(who, `respond_to_owner_approval(${quote(row.approvalRequestId)},'approved',
    'Reviewed synthetic valve invoice',${row.version},${quote(randomUUID())})`);
  const ownerRows = (order) => {
    const rows = approvalList(predecessor, order);
    return owners.map(({ ownerEntityId, who }) => ({ who, row: rows.find((item) => item.ownerEntityId === ownerEntityId) }));
  };
  const historic = startReview("historic", 140000);
  const [historicA, historicB] = ownerRows(historic.orderId);
  assert.equal(decide(historicA.who, historicA.row).workOrderStatus, "awaiting_approval");
  const completed = decide(historicB.who, historicB.row);
  assert.equal(completed.workOrderStatus, "completed");
  transition(predecessor, historic.orderId, completed.workOrderVersion, "close");
  const journal = command(admin, `record_work_order_cost(${org},${quote(historic.orderId)},${historic.amount},'USD',
    'Historical synthetic invoice','staff-handoff-historical-cost')`).journalTransactionId;
  const statementArgs = [org, book, quote(owners[0].ownerEntityId), property, quote(periodStart), quote(periodEnd)].join(",");
  const draft = command(admin, `get_owner_statement_draft(${statementArgs})`);
  assert.equal(draft.expenseMinor, historic.amount / 2);
  const finalized = command(admin, `finalize_owner_statement(${statementArgs},${quote(draft.sha256Hex)},'staff-handoff-owner-statement')`);
  assert.ok(finalized.statementSnapshotId);

  const open = startReview("open", 150000);
  const [openA, openB] = ownerRows(open.orderId);
  assert.equal(decide(openA.who, openA.row).workOrderStatus, "awaiting_approval");
  const ownerApprovedBefore = ownerRead(ownerA, openA.row.approvalRequestId);
  const ownerPendingBefore = ownerRead(ownerB, openB.row.approvalRequestId);
  assert.equal(ownerApprovedBefore[0].status, "approved");
  assert.equal(ownerPendingBefore[0].status, "pending");
  assert.deepEqual(ownerRead(ownerA, openB.row.approvalRequestId), []);

  const estimate = createOrder(predecessor, "revised estimate handoff", 140000);
  const [originalA, originalB] = ownerRows(estimate.workOrderId);
  const rejection = command(ownerA, `respond_to_owner_approval(${quote(originalA.row.approvalRequestId)},'rejected',
    'Choose the alternate valve',${originalA.row.version},${quote(randomUUID())})`);
  const revised = command(predecessor, `request_work_order_estimate_approval(${org},${quote(estimate.workOrderId)},125000,'USD',
    ${rejection.workOrderVersion},'Confirmed alternate valve price',${quote(randomUUID())})`);
  assert.equal(revised.approvalRound, 2);
  const [revisedA, revisedB] = owners.map(({ who, ownerEntityId }) => ({ who, row: approvalList(predecessor, estimate.workOrderId)
    .find((item) => item.ownerEntityId === ownerEntityId && item.status === "pending") }));
  assert.equal(decide(revisedA.who, revisedA.row).workOrderApprovalStatus, "pending");
  const reviewPage = (who, after = "null") => command(who,
    `get_operator_work_order_approvals(${org},${quote(estimate.workOrderId)},${after},1)`, "aal1");
  const exactApproval = (who, approval) => command(who, `get_operator_owner_approval_detail(${org},${quote(approval)})`, "aal1").items;
  const originalDecision = ownerRead(ownerA, originalA.row.approvalRequestId);
  assert.equal(originalDecision[0].status, "rejected");
  assert.equal(originalDecision[0].approvalRound, undefined);
  assert.equal(originalDecision[0].latestRound, undefined);
  assert.deepEqual(reviewPage(successor), { items: [], nextId: null });
  assert.deepEqual(exactApproval(successor, revisedB.row.approvalRequestId), []);
  assert.throws(() => exactApproval(ownerA, originalA.row.approvalRequestId), /ORGANIZATION_SCOPE_DENIED/);

  const approvalHistory = (order) => `select jsonb_agg(jsonb_build_object('request',to_jsonb(a),'decision',to_jsonb(d)) order by a.id)
    from public.owner_approval_requests a left join public.owner_approval_decisions d on d.approval_request_id=a.id
    where a.work_order_id=${quote(order)}`;
  const footprint = () => JSON.parse(sql(`select jsonb_build_object(
    'request',(select to_jsonb(r) from public.maintenance_requests r where r.id=${quote(open.requestId)}),
    'order',(select to_jsonb(w) from public.work_orders w where w.id=${quote(open.orderId)}),
    'openApproval',(${approvalHistory(open.orderId)}),'historicApproval',(${approvalHistory(historic.orderId)}),
    'estimateApproval',(${approvalHistory(estimate.workOrderId)}),
    'historicalJournal',(select to_jsonb(j) from public.journal_transactions j where j.id=${quote(journal)}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.journal_transaction_id=${quote(journal)}),
    'statement',(select to_jsonb(s) from reporting.owner_statement_snapshots s where s.id=${quote(finalized.statementSnapshotId)}));`));
  const due = sql("select current_date - 1;");
  const assign = (who, assignee, revision, key) => command(who, `record_operational_follow_up(${org},'work_order',${quote(open.orderId)},
    ${revision},${quote(key)},${quote(assignee)},${quote(due)},'owner')`);
  const followUp = (who) => command(who, `get_operational_follow_up(${org},'work_order',${quote(open.orderId)})`);
  const attention = (who) => command(who, `get_operational_attention_page(${org})`).items.find((item) => item.resourceId === open.orderId);
  const detail = (who) => command(who, `get_operator_maintenance_detail(${org},${quote(open.requestId)})`).items;
  const maintenance = (who, view = "open") => command(who, `get_operator_maintenance_page(${org},${quote(view)},null,25)`);
  const viewJournal = (who) => JSON.parse(actor(who, `select to_jsonb(j) from public.journal_transactions j where j.id=${quote(journal)};`) || "null");
  const oldAssignKey = randomUUID();
  assert.equal(assign(predecessor, previousStaff.membershipId, 0, oldAssignKey).revision, 1);
  assert.ok(attention(predecessor).assigneeLabel);
  assert.equal(attention(successor), undefined);
  assert.deepEqual(detail(successor), []);
  assert.deepEqual(approvalList(successor, open.orderId), []);
  assert.equal(viewJournal(successor), null);
  assert.equal(viewJournal(predecessor).id, journal);
  assert.throws(() => assign(predecessor, nextStaff.membershipId, 1, randomUUID()), /FOLLOW_UP_ASSIGNEE_UNAVAILABLE/);
  const before = footprint();
  assert.ok(before.request.created_at && before.order.scheduled_start && before.order.started_at);
  assert.ok(ownerApprovedBefore[0].requestedAt && ownerApprovedBefore[0].decidedAt && ownerPendingBefore[0].requestedAt);
  assert.equal(before.entries.length, 2);
  assert.equal(before.entries.reduce((sum, line) => sum + line.debit_minor - line.credit_minor, 0), 0);
  assert.ok(before.statement.sha256_hex);

  const scopeKey = randomUUID();
  const grantScope = () => command(admin, `replace_staff_property_scopes(${quote(nextStaff.membershipId)},array[${property}]::uuid[],
    ${nextStaff.version},'Cover primary property repairs and unpaid approval work',${quote(scopeKey)})`);
  const granted = grantScope();
  assert.deepEqual(granted.propertyIds, [primaryProperty]);
  assert.deepEqual(grantScope(), granted);
  const revokeKey = randomUUID();
  const revoke = (level) => command(admin, `revoke_staff_membership(${quote(previousStaff.membershipId)},${previousStaff.version},
    'Property operations assignment ended',${quote(revokeKey)})`, level);
  assert.throws(() => revoke("aal1"), /MFA_STEP_UP_REQUIRED/);
  assert.equal(revoke().status, "revoked");
  assert.equal(revoke().status, "revoked");
  assert.deepEqual(footprint(), before);

  for (const read of [() => attention(predecessor), () => detail(predecessor), () => approvalList(predecessor, open.orderId),
    () => followUp(predecessor), () => assign(predecessor, previousStaff.membershipId, 0, oldAssignKey),
    () => reviewPage(predecessor), () => exactApproval(predecessor, originalA.row.approvalRequestId)]) {
    assert.throws(read, /ORGANIZATION_SCOPE_DENIED/);
  }
  assert.throws(() => transition(predecessor, open.orderId, before.order.version, "close"), /PROPERTY_SCOPE_DENIED/);
  assert.equal(viewJournal(predecessor), null);
  const fallback = followUp(successor);
  assert.equal(fallback.revision, 1);
  assert.equal(fallback.assigneeMembershipId, null);
  assert.equal(fallback.assignmentEnded, true);
  assert.equal(fallback.dueOn, due);
  assert.equal(attention(successor).assigneeLabel, null);
  assert.equal(attention(successor).waitingReason, "owner");
  assert.equal(detail(successor)[0].workOrder.workOrderId, open.orderId);
  assert.deepEqual(maintenance(successor).items.map((item) => item.maintenanceRequestId).sort(), [open.requestId, estimate.requestId].sort());
  assert.deepEqual(maintenance(successor, "history").items.map((item) => item.maintenanceRequestId), [historic.requestId]);
  assert.deepEqual(approvalList(successor, open.orderId).map((row) => row.status).sort(), ["approved", "pending"]);
  assert.deepEqual(viewJournal(successor), before.historicalJournal);
  assert.equal(actor(successor, `select count(*) from public.properties where id=${quote(separateProperty)};`), "0");
  assert.deepEqual(ownerRead(ownerA, openA.row.approvalRequestId), ownerApprovedBefore);
  assert.deepEqual(ownerRead(ownerB, openB.row.approvalRequestId), ownerPendingBefore);
  assert.throws(() => decide(successor, openB.row), /OWNER_APPROVAL_SCOPE_DENIED/);
  const expectedReview = { round: 2, pending: 1, approved: 1, rejected: 0, canceled: 0, expired: 0 };
  const roundRows = [];
  for (let page = reviewPage(successor); ; page = reviewPage(successor, quote(page.nextId))) {
    assert.deepEqual(page.latestReview, expectedReview);
    assert.equal(page.items.length, 1);
    roundRows.push(page.items[0]);
    assert.ok(roundRows.length <= 4);
    if (!page.nextId) break;
  }
  assert.deepEqual(roundRows.map((item) => item.approvalRound), [2, 2, 1, 1]);
  const [originalHistory] = exactApproval(successor, originalA.row.approvalRequestId);
  assert.deepEqual(originalHistory, { ...originalDecision[0], approvalRound: 1, latestRound: 2 });
  assert.equal(exactApproval(successor, originalB.row.approvalRequestId)[0].status, "canceled");
  assert.deepEqual(exactApproval(successor, revisedB.row.approvalRequestId),
    roundRows.filter((item) => item.approvalRequestId === revisedB.row.approvalRequestId));
  assert.deepEqual(ownerRead(ownerA, revisedB.row.approvalRequestId), []);
  assert.deepEqual(ownerRead(ownerB, revisedA.row.approvalRequestId), []);
  assert.throws(() => decide(successor, revisedB.row), /OWNER_APPROVAL_SCOPE_DENIED/);
  assert.throws(() => assign(successor, previousStaff.membershipId, 1, randomUUID()), /FOLLOW_UP_ASSIGNEE_UNAVAILABLE/);
  const assignKey = randomUUID();
  const reassigned = assign(successor, nextStaff.membershipId, 1, assignKey);
  assert.equal(reassigned.revision, 2);
  assert.deepEqual(assign(successor, nextStaff.membershipId, 1, assignKey), reassigned);
  assert.equal(followUp(successor).assigneeMembershipId, nextStaff.membershipId);
  assert.equal(attention(successor).requestId, open.requestId);
  assert.ok(attention(successor).assigneeLabel);
  assert.deepEqual(footprint(), before);
  assert.equal(decide(ownerB, revisedB.row).workOrderApprovalStatus, "approved");
  assert.deepEqual(reviewPage(successor).latestReview, { ...expectedReview, pending: 0, approved: 2 });
  assert.deepEqual(exactApproval(successor, originalA.row.approvalRequestId), [originalHistory]);
  const outstandingDecision = decide(ownerB, openB.row);
  assert.equal(outstandingDecision.workOrderStatus, "completed");
  const closed = transition(successor, open.orderId, outstandingDecision.workOrderVersion, "close");
  assert.equal(closed.status, "closed");
  assert.equal(attention(successor), undefined);
  const afterClose = footprint();
  assert.ok(afterClose.order.completed_at && afterClose.request.closed_at);
  assert.deepEqual(afterClose.openApproval.find(({ request }) => request.id === openA.row.approvalRequestId),
    before.openApproval.find(({ request }) => request.id === openA.row.approvalRequestId));
  assert.equal(afterClose.openApproval.find(({ request }) => request.id === openB.row.approvalRequestId).request.status, "approved");
  for (const key of ["historicApproval", "historicalJournal", "entries", "statement"]) {
    assert.deepEqual(afterClose[key], before[key]);
  }
  assert.deepEqual(afterClose.estimateApproval.filter(({ request }) => request.approval_round === 1),
    before.estimateApproval.filter(({ request }) => request.approval_round === 1));
  const trace = JSON.parse(sql(`select jsonb_build_object(
    'scopeAudits',(select count(*) from audit.audit_events where resource_id=${quote(nextStaff.membershipId)} and action_code='membership.scopes_changed'),
    'revokeAudits',(select count(*) from audit.audit_events where resource_id=${quote(previousStaff.membershipId)} and action_code='membership.revoked'),
    'followUpAudits',(select count(*) from audit.audit_events where correlation_id in (${quote(oldAssignKey)},${quote(assignKey)})),
    'followUpEvents',(select count(*) from private.outbox_events where correlation_id in (${quote(oldAssignKey)},${quote(assignKey)})));`));
  assert.deepEqual(trace, { scopeAudits: 1, revokeAudits: 1, followUpAudits: 2, followUpEvents: 2 });

  console.log(JSON.stringify({ postgres, migrations, verifiedStaffInvitations: 2, scopeReplacements: trace.scopeAudits,
    staffRevocations: trace.revokeAudits, staleStaffRightsRemoved: true, openFollowUpReassigned: true, exactOwnerApprovalHistory: true,
    originalTimestampsPreserved: true, orderCompletedAfterHandoff: true, balancedHistoricalJournalPreserved: true, finalizedOwnerStatementPreserved: true,
    revisedEstimateRoundVisibleAcrossPages: true, earlierRejectedApprovalRetained: true, coOwnerDecisionsRemainSeparate: true,
    scope: "staff authority within one operating workspace", excluded: ["legal ownership transfer", "cross-workspace management transfer", "provider activity"] }));
});
