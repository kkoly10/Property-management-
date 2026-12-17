import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { seedOperatorOwnerApprovalBacklog, seedReplacedOperatorApprovalWorkOrder } from "./operator-owner-approval-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_operator_owner_approval_queue";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (statement) => psql(database, statement, { script: true });
  const identity = (label) => ({ id: randomUUID(), email: `${label}@operator-approval-fixture.example.invalid` });
  const addIdentities = (people) => run(`insert into auth.users(id,email,email_confirmed_at) values ${people.map((person) =>
    `(${quote(person.id)},${quote(person.email)},now())`).join(",")};`);
  const workspace = (label) => {
    const people = ["admin", "manager", "other-manager", "owner-a", "owner-b", "resident"].map((role) => identity(`${label}-${role}`));
    addIdentities(people);
    const fixture = prepareMaintenancePostgresFixture(psql, database, people);
    const unit = run(`select unit_id from public.tenancies where id=${quote(fixture.episode.tenancyId)};`);
    return { ...fixture, unit: quote(unit) };
  };
  const first = workspace("first");
  const other = workspace("other");

  const { retired, replacement } = seedReplacedOperatorApprovalWorkOrder(first);
  const rejected = first.createOrder(first.predecessor, "recorded rejection retained", 12500);
  const rejectedId = run(`select id from public.owner_approval_requests where work_order_id=${quote(rejected.workOrderId)}
    and owner_entity_id=${quote(first.owners[0].ownerEntityId)};`);
  assert.equal(first.command(first.ownerA, `respond_to_owner_approval(${quote(rejectedId)},'rejected','Scope needs a second estimate.',1,${key()})`)
    .approvalRequestStatus, "rejected");

  seedOperatorOwnerApprovalBacklog(first, 150, 110, "APPROVAL-FIXTURE-MAIN-");
  const scopedElsewhere = quote(first.separateProperty);
  const extraUnit = first.command(first.admin, `create_unit(${first.org},${scopedElsewhere},null,'B','Apartment',
    2,1,700,${key()})`).unitId;
  const earlier = run("select (current_date-30)::text;");
  first.command(first.admin, `create_ownership_interest(${first.org},${scopedElsewhere},${quote(first.owners[1].ownerEntityId)},
    1,${quote(earlier)},null,${key()})`);
  seedOperatorOwnerApprovalBacklog({ ...first, property: scopedElsewhere, unit: quote(extraUnit) }, 3, 3, "APPROVAL-FIXTURE-OUTSIDE-");
  seedOperatorOwnerApprovalBacklog(other, 4, 4, "APPROVAL-FIXTURE-OTHER-");

  const accountant = identity("first-accountant");
  const readOnly = identity("first-read-only");
  addIdentities([accountant, readOnly]);
  run(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${first.org},${quote(accountant.id)},'accountant','active'),
      (${first.org},${quote(readOnly.id)},'read_only_auditor','active'),
      (${other.org},${quote(first.admin.id)},'org_admin','active');
    update public.owner_approval_requests set requested_at='2025-06-01T12:00:00Z'
    where organization_id in (${first.org},${other.org});`);

  const approval = (workspace, actor, id, org = workspace.org) =>
    workspace.command(actor, `get_operator_owner_approval_detail(${org},${quote(id)})`);
  const page = (workspace, actor, view = "open", cursor = null, limit = 13, org = workspace.org) =>
    workspace.command(actor, `get_operator_owner_approval_page(${org},${quote(view)},${cursor ? quote(cursor) : "null"},${limit})`);
  const ordered = (org, property, open) => JSON.parse(run(`select coalesce(jsonb_agg(id order by requested_at desc,id desc),'[]'::jsonb)
    from public.owner_approval_requests where organization_id=${org} and property_id=${property}
      and (status='pending')=${open};`));
  const expectedOpen = ordered(first.org, first.property, true);
  const expectedHistory = ordered(first.org, first.property, false);
  const outside = ordered(first.org, scopedElsewhere, true);
  const otherOpen = ordered(other.org, other.property, true);
  const countBacklog = run(`select count(*) from public.maintenance_requests where organization_id=${first.org}
    and property_id=${first.property} and public_reference like 'APPROVAL-FIXTURE-MAIN-%' and status not in ('closed','canceled');`);
  assert.equal(countBacklog, "150");
  assert.ok(expectedOpen.length > 105);
  assert.equal(run(`select count(distinct requested_at) from public.owner_approval_requests
    where organization_id=${first.org} and property_id=${first.property};`), "1");
  assert.equal(first.command(first.predecessor, `get_operator_owner_approval_workspace(${first.org})`).items.length, 100);
  const summary = { open: expectedOpen.length, history: expectedHistory.length };
  for (const [view, expected, limit] of [["open", expectedOpen, 13], ["history", expectedHistory, 1]]) {
    const seen = [];
    let cursor = null;
    do {
      const slice = page(first, first.predecessor, view, cursor, limit);
      assert.deepEqual(slice.summary, summary);
      assert.ok(slice.items.length <= limit);
      seen.push(...slice.items.map(({ approvalRequestId }) => approvalRequestId));
      cursor = slice.nextId;
    } while (cursor && seen.length <= expected.length);
    assert.equal(cursor, null);
    assert.deepEqual(seen, expected);
    assert.equal(new Set(seen).size, expected.length);
  }

  const oldId = run(`select id from public.owner_approval_requests where work_order_id=${quote(retired.workOrderId)}
    and owner_entity_id=${quote(first.owners[0].ownerEntityId)};`);
  const original = approval(first, first.predecessor, oldId);
  assert.equal(original.items[0].approvalRequestId, oldId);
  assert.equal(original.items[0].workOrderId, retired.workOrderId);
  assert.equal(original.items[0].workOrderStatus, "canceled");
  assert.equal(original.maintenanceRequestId, retired.requestId);
  assert.equal(first.command(first.predecessor, `get_operator_maintenance_detail(${first.org},${quote(retired.requestId)})`)
    .items[0].workOrder.workOrderId, replacement.workOrderId);
  assert.deepEqual(first.command(first.predecessor,
    `get_operator_work_order_approvals(${first.org},${quote(retired.workOrderId)},null,25)`)
    .items.find((item) => item.approvalRequestId === oldId), original.items[0]);
  assert.equal(approval(first, first.predecessor, rejectedId).items[0].reason, "Scope needs a second estimate.");
  assert.throws(() => page(first, first.predecessor, "open", oldId), /INVALID_APPROVAL_CURSOR/);
  assert.throws(() => page(first, first.predecessor, "open", outside[0]), /INVALID_APPROVAL_CURSOR/);
  assert.throws(() => page(first, first.predecessor, "open", otherOpen[0]), /INVALID_APPROVAL_CURSOR/);
  assert.throws(() => page(first, first.predecessor, "open", null, 51), /INVALID_APPROVAL_PAGE/);

  const empty = { items: [], maintenanceRequestId: null };
  assert.deepEqual(approval(first, first.predecessor, outside[0]), empty);
  assert.deepEqual(approval(first, first.admin, otherOpen[0]), empty);
  assert.deepEqual(approval(first, first.admin, key().slice(1, -1)), empty);
  assert.deepEqual(approval(first, accountant, oldId), { ...original, maintenanceRequestId: null });
  assert.deepEqual(first.command(accountant, `get_operator_maintenance_detail(${first.org},${quote(retired.requestId)})`), { items: [] });
  assert.deepEqual(approval(first, readOnly, oldId), empty);
  assert.deepEqual(page(first, readOnly), { items: [], nextId: null, summary: { open: 0, history: 0 } });
  assert.deepEqual(page(first, first.successor).items.map(({ approvalRequestId }) => approvalRequestId), outside);
  assert.deepEqual(page(first, first.admin).summary, { open: summary.open + outside.length, history: summary.history });
  assert.deepEqual(page(first, first.admin, "open", null, 13, other.org).items.map(({ approvalRequestId }) => approvalRequestId), otherOpen);
  assert.throws(() => page(first, first.predecessor, "open", null, 13, other.org), /ORGANIZATION_SCOPE_DENIED/);

  assert.throws(() => page(first, first.ownerA), /ORGANIZATION_SCOPE_DENIED/);
  const { approvalRound, latestRound, ...ownerProjection } = original.items[0];
  assert.equal(approvalRound, 1);
  assert.equal(latestRound, 1);
  assert.deepEqual(first.command(first.ownerA, `get_owner_approval_detail(${quote(oldId)})`).items, [ownerProjection]);
  assert.deepEqual(first.command(first.ownerB, `get_owner_approval_detail(${quote(oldId)})`).items, []);
  assert.deepEqual(first.command(first.ownerA, `get_owner_approval_detail(${quote(otherOpen[0])})`).items, []);
  assert.throws(() => run(`set role service_role; select public.get_operator_owner_approval_page(${first.org},'open',null,1);`), /permission denied/);

  const dashboard = (who, selectedProperty = "null", workspace = first.org) => first.command(who,
    `get_operator_command_center(${workspace},${selectedProperty},null,current_date-29,current_date)`, "aal1");
  const pendingAlerts = (center) => center.attention.filter(({ kind }) => kind === "owner_approval");
  const historicalActivity = (center) => center.activity.find(({ resourceId }) => resourceId === rejectedId);
  const approvalPath = "/app/owner-approvals/";
  const manager = dashboard(first.predecessor);
  const ownerFinance = dashboard(accountant, first.property);
  const auditor = dashboard(readOnly, first.property);
  const managerOnAnotherProperty = dashboard(first.successor);
  const secondWorkspace = dashboard(first.admin, "null", other.org);
  for (const [center, expected, allowedIds] of [[manager, expectedOpen, expectedOpen], [ownerFinance, expectedOpen, expectedOpen],
    [auditor, expectedOpen, []], [managerOnAnotherProperty, outside, outside], [secondWorkspace, otherOpen, otherOpen]]) {
    assert.equal(center.domains.owners, true);
    assert.equal(center.domains.ownerApprovalQueue, allowedIds.length > 0);
    assert.equal(center.metrics.pendingOwnerApprovals, expected.length);
    const alerts = pendingAlerts(center);
    assert.equal(alerts.length, Math.min(expected.length, 12));
    for (const { href, amountMinor, currencyCode } of alerts) {
      assert.equal(amountMinor, 15000);
      assert.equal(currencyCode, "USD");
      if (!allowedIds.length) assert.equal(href, null);
      else {
        assert.ok(href.startsWith(approvalPath));
        assert.ok(allowedIds.includes(href.slice(approvalPath.length)));
      }
    }
  }
  assert.equal(historicalActivity(manager).href, approvalPath + rejectedId);
  assert.equal(historicalActivity(ownerFinance).href, approvalPath + rejectedId);
  assert.equal(historicalActivity(auditor).href, null);
  assert.equal(historicalActivity(managerOnAnotherProperty), undefined);
  assert.equal(historicalActivity(secondWorkspace), undefined);
  assert.equal(approval(first, accountant, rejectedId).items[0].approvalRequestId, rejectedId);
  assert.deepEqual(approval(first, readOnly, rejectedId), empty);
  assert.throws(() => dashboard(first.predecessor, scopedElsewhere), /PROPERTY_FILTER_SCOPE_DENIED/);
  assert.ok(managerOnAnotherProperty.attention.some(({ kind, href }) => kind === "work_order" && href.startsWith("/app/maintenance/")));

  const ownerPage = (who, view, cursor = null, limit = 13) => first.command(who,
    `get_owner_approval_page(${quote(view)},${cursor ? quote(cursor) : "null"},${limit})`);
  const ownerActor = first.ownerA;
  const ownExpected = (pending) => JSON.parse(run(`select jsonb_agg(id order by requested_at desc,id desc)
    from public.owner_approval_requests where organization_id=${first.org}
      and owner_entity_id=${quote(first.owners[0].ownerEntityId)} and (status='pending')=${pending};`));
  const ownPending = ownExpected(true);
  const ownHistory = ownExpected(false);
  const ownerSummary = { pending: 110, history: 2 };
  assert.equal(ownPending.length, ownerSummary.pending);
  assert.equal(ownHistory.length, ownerSummary.history);
  for (const [view, expected, limit] of [["pending", ownPending, 13], ["history", ownHistory, 1]]) {
    const seen = [];
    let cursor = null;
    do {
      const slice = ownerPage(ownerActor, view, cursor, limit);
      assert.deepEqual(slice.summary, ownerSummary);
      assert.ok(slice.items.length <= limit);
      seen.push(...slice.items.map(({ approvalRequestId }) => approvalRequestId));
      cursor = slice.nextId;
    } while (cursor && seen.length <= expected.length);
    assert.equal(cursor, null);
    assert.deepEqual(seen, expected);
  }

  const firstOwnerPage = ownerPage(ownerActor, "pending");
  const anchor = firstOwnerPage.items.at(-1);
  assert.equal(firstOwnerPage.nextId, anchor.approvalRequestId);
  assert.throws(() => ownerPage(ownerActor, "history", anchor.approvalRequestId), /INVALID_APPROVAL_CURSOR/);
  assert.throws(() => ownerPage(ownerActor, "pending", ownHistory[0]), /INVALID_APPROVAL_CURSOR/);
  assert.throws(() => ownerPage(first.ownerB, "pending", anchor.approvalRequestId), /INVALID_APPROVAL_CURSOR/);
  assert.throws(() => ownerPage(ownerActor, "pending", otherOpen[0]), /INVALID_APPROVAL_CURSOR/);

  const decided = first.command(ownerActor, `respond_to_owner_approval(${quote(anchor.approvalRequestId)},'approved',
    'Reviewed the current estimate.',${anchor.version},${key()})`);
  assert.equal(decided.approvalRequestVersion, anchor.version + 1);
  assert.throws(() => ownerPage(ownerActor, "pending", anchor.approvalRequestId), /INVALID_APPROVAL_CURSOR/);
  const updatedSummary = { pending: 109, history: 3 };
  assert.deepEqual(ownerPage(ownerActor, "pending").summary, updatedSummary);
  const recorded = ownerPage(ownerActor, "history");
  assert.deepEqual(recorded.summary, updatedSummary);
  const exact = first.command(ownerActor, `get_owner_approval_detail(${quote(anchor.approvalRequestId)})`).items[0];
  assert.equal(exact.status, "approved");
  assert.equal(exact.reason, "Reviewed the current estimate.");
  assert.ok(recorded.items.some(({ approvalRequestId }) => approvalRequestId === exact.approvalRequestId));
  assert.ok(!ownerPage(ownerActor, "history", exact.approvalRequestId).items.some(({ approvalRequestId }) => approvalRequestId === exact.approvalRequestId));

  console.log(JSON.stringify({ postgres, migrations, repairs: Number(countBacklog), pendingApprovals: expectedOpen.length,
    sameTimestamps: true, historicalApprovals: expectedHistory.length, replacedWorkOrderRead: true, financeOnlyDetail: true,
    propertyAndWorkspaceIsolation: true, ownerPortalPreserved: true, stablePagesAndExactTotals: true,
    dashboardApprovalActionScope: true, dashboardReadOnlyCountsPreserved: true, exactDashboardApprovalHistory: true,
    ownerPortalCursor: { before: ownerSummary, after: updatedSummary, invalidWhenViewChanges: true,
      otherOwnerAndWorkspaceDenied: true, sameTimestampPaging: true, exactDecisionInHistory: true } }));
});
