import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";
const database = "crecy_staff_handoff_fixture";
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const sql = (statement) => psql(database, statement, { script: true });
  const actor = (person, statement, level = "aal2") => sql(
    `set role authenticated; set request.jwt.claim.sub=${quote(person.id)}; set request.jwt.claim.aal=${quote(level)}; ${statement}`,
  );
  const person = (label) => ({ id: randomUUID(), email: `${label}@handoff-fixture.example.invalid` });
  const [admin, predecessor, successor, ownerA, ownerB, resident] =
    ["admin", "predecessor", "successor", "owner-a", "owner-b", "resident"].map(person);
  sql(`insert into auth.users(id,email,email_confirmed_at) values ${[admin, predecessor, successor, ownerA, ownerB, resident]
    .map((identity) => `(${quote(identity.id)},${quote(identity.email)},now())`).join(",")};`);
  const command = (who, call, level) => JSON.parse(actor(who, `select public.${call};`, level) || "null");
  const { organizationId } = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Handoff Fixture','staff-handoff-fixture','property_manager','US','en-US','America/New_York',
    ${quote(binding)},'staff-handoff-organization');`));
  const org = quote(organizationId);
  // Use the published Pro feature set in the disposable tenant.
  sql(`update public.organization_subscriptions set plan_code='pro',status='active' where organization_id=${org};
    update public.organizations set settings=settings||'{"work_order_completion_evidence_required":"false"}' where id=${org};`);
  const { operatingEntityId, accountingBookId } = command(admin, `create_operating_entity_and_book(
    ${org},'Handoff Fixture LLC','Handoff Fixture','US','company','USD','Handoff Fixture Book','staff-handoff-book')`);
  const book = quote(accountingBookId);
  const { today, startedOn, periodStart, periodEnd } = JSON.parse(sql(`select jsonb_build_object(
    'today',current_date,'startedOn',current_date-14,'periodStart',date_trunc('month',current_date)::date,
    'periodEnd',(date_trunc('month',current_date)+interval '1 month - 1 day')::date);`));

  function createProperty(slug, street) {
    return command(admin, `create_property(${org},${quote(operatingEntityId)},${book},'US_NATIONAL',
      ${quote(`Handoff fixture ${slug}`)},'multifamily',${quote(street)},null,'Richmond','VA','23220','US','America/New_York',
      ${quote(`staff-handoff-property-${slug}`)})`).propertyId;
  }
  const primaryProperty = createProperty("primary", "10 Fixture Street");
  const separateProperty = createProperty("separate", "20 Fixture Street");
  const property = quote(primaryProperty);
  const unitId = command(admin, `create_unit(${org},${property},null,'101','Apartment',2,1,850,'staff-handoff-unit')`).unitId;
  const unit = quote(unitId);
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const documentId = randomUUID();
  // Only synthetic signed-file metadata is needed to create the active tenancy fixture.
  sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values (${quote(documentId)},${org},${property},${unit},'signed_lease','Synthetic signed agreement',${quote(admin.id)});
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values (${quote(randomUUID())},${org},${quote(documentId)},1,'private-documents','fixtures/staff-handoff-agreement.pdf',
        'application/pdf',128,${quote(hash("Synthetic signed file"))},'staff-handoff-agreement.pdf',${quote(admin.id)},'clean');`);
  const household = { displayName: "Fixture resident household", members: [{ firstName: "Fixture", lastName: "Resident",
    email: resident.email, primaryContact: true, financiallyResponsible: true }] };
  const lease = { source: "operator_supplied", startDate: startedOn, endDate: "", rentAmountMinor: 110000,
    currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: documentId };
  const episode = command(admin, `activate_existing_lease(${org},${property},${unit},${json(household)},${json(lease)},
    0,${quote(today)},'staff-handoff-activate')`);
  assert.equal(episode.possessionStatus, "active");
  const tenancy = quote(episode.tenancyId);
  const residentPerson = sql(`select person_id from public.household_members where household_id=${quote(episode.householdId)};`);

  function inviteRelationship(who, kind, relationId, surface) {
    const token = hash(randomUUID());
    const invitation = command(admin, `invite_relationship_user(${org},${quote(who.id)},${quote(kind)},${quote(relationId)},
      ${quote(who.email)},'en-US',${quote(surface)},${quote(token)},${quote(token.slice(0, 10))},${quote(randomUUID())})`);
    assert.ok(invitation.invitationId);
    command(who, `accept_relationship_invitation(${quote(token)})`);
  }
  inviteRelationship(resident, "resident_person", residentPerson, "crecy_living");
  function createOwner(who, label) {
    const { ownerEntityId } = command(admin, `create_owner_entity(${org},${quote(`Fixture owner ${label}`)},'person',
      ${quote(who.email)},null,${quote(randomUUID())})`);
    command(admin, `create_ownership_interest(${org},${property},${quote(ownerEntityId)},0.5,${quote(startedOn)},null,${quote(randomUUID())})`);
    inviteRelationship(who, "owner_entity", ownerEntityId, "crecy_owner");
    return { who, ownerEntityId };
  }
  const owners = [createOwner(ownerA, "A"), createOwner(ownerB, "B")];

  function inviteStaff(who, propertyId) {
    const token = hash(randomUUID());
    const invited = command(admin, `invite_staff_member(${org},${quote(who.id)},${quote(who.email)},'property_manager',
      array[${quote(propertyId)}]::uuid[],now(),null,false,'en-US',${quote(token)},${quote(token.slice(0, 10))},
      'Disposable property operations handoff',${quote(randomUUID())})`);
    const accepted = command(who, `accept_staff_invitation(${quote(token)})`);
    assert.equal(accepted.membershipId, invited.membershipId);
    assert.equal(accepted.status, "active");
    return accepted;
  }
  const previousStaff = inviteStaff(predecessor, primaryProperty);
  const nextStaff = inviteStaff(successor, separateProperty);
  const vendor = command(admin, `create_vendor(${org},'Handoff fixture vendor',null,null,'staff-handoff-vendor')`).vendorId;
  const transition = (who, order, version, action, actual = "null", key = randomUUID()) => command(who,
    `transition_work_order(${quote(order)},${version},${quote(action)},null,now()-interval '2 hours',now()-interval '1 hour',
      ${actual},'Synthetic fixture repair completed',null,${quote(key)})`);

  function startReview(label, amount) {
    const request = command(resident, `submit_maintenance_request(${tenancy},'plumbing',${quote(`Fixture repair ${label}`)},
      'Synthetic repair used to check operational and approval history.',null,null,'[]'::jsonb,array[]::uuid[],${quote(randomUUID())})`);
    const order = command(predecessor, `create_and_assign_work_order(${org},${quote(request.maintenanceRequestId)},${quote(vendor)},
      'Replace fixture valve',null,null,${amount},'USD',true,null,${quote(randomUUID())})`);
    transition(predecessor, order.workOrderId, 1, "accept");
    transition(predecessor, order.workOrderId, 2, "schedule");
    transition(predecessor, order.workOrderId, 3, "start");
    assert.equal(transition(predecessor, order.workOrderId, 4, "complete", amount).status, "awaiting_approval");
    return { requestId: request.maintenanceRequestId, orderId: order.workOrderId, amount };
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

  const approvalHistory = (order) => `select jsonb_agg(jsonb_build_object('request',to_jsonb(a),'decision',to_jsonb(d)) order by a.id)
    from public.owner_approval_requests a left join public.owner_approval_decisions d on d.approval_request_id=a.id
    where a.work_order_id=${quote(order)}`;
  const footprint = () => JSON.parse(sql(`select jsonb_build_object(
    'request',(select to_jsonb(r) from public.maintenance_requests r where r.id=${quote(open.requestId)}),
    'order',(select to_jsonb(w) from public.work_orders w where w.id=${quote(open.orderId)}),
    'openApproval',(${approvalHistory(open.orderId)}),'historicApproval',(${approvalHistory(historic.orderId)}),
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
    () => followUp(predecessor), () => assign(predecessor, previousStaff.membershipId, 0, oldAssignKey)]) {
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
  assert.deepEqual(maintenance(successor).items.map((item) => item.maintenanceRequestId), [open.requestId]);
  assert.deepEqual(maintenance(successor, "history").items.map((item) => item.maintenanceRequestId), [historic.requestId]);
  assert.deepEqual(approvalList(successor, open.orderId).map((row) => row.status).sort(), ["approved", "pending"]);
  assert.deepEqual(viewJournal(successor), before.historicalJournal);
  assert.equal(actor(successor, `select count(*) from public.properties where id=${quote(separateProperty)};`), "0");
  assert.deepEqual(ownerRead(ownerA, openA.row.approvalRequestId), ownerApprovedBefore);
  assert.deepEqual(ownerRead(ownerB, openB.row.approvalRequestId), ownerPendingBefore);
  assert.throws(() => decide(successor, openB.row), /OWNER_APPROVAL_SCOPE_DENIED/);
  assert.throws(() => assign(successor, previousStaff.membershipId, 1, randomUUID()), /FOLLOW_UP_ASSIGNEE_UNAVAILABLE/);
  const assignKey = randomUUID();
  const reassigned = assign(successor, nextStaff.membershipId, 1, assignKey);
  assert.equal(reassigned.revision, 2);
  assert.deepEqual(assign(successor, nextStaff.membershipId, 1, assignKey), reassigned);
  assert.equal(followUp(successor).assigneeMembershipId, nextStaff.membershipId);
  assert.equal(attention(successor).requestId, open.requestId);
  assert.ok(attention(successor).assigneeLabel);
  assert.deepEqual(footprint(), before);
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
  const trace = JSON.parse(sql(`select jsonb_build_object(
    'scopeAudits',(select count(*) from audit.audit_events where resource_id=${quote(nextStaff.membershipId)} and action_code='membership.scopes_changed'),
    'revokeAudits',(select count(*) from audit.audit_events where resource_id=${quote(previousStaff.membershipId)} and action_code='membership.revoked'),
    'followUpAudits',(select count(*) from audit.audit_events where correlation_id in (${quote(oldAssignKey)},${quote(assignKey)})),
    'followUpEvents',(select count(*) from private.outbox_events where correlation_id in (${quote(oldAssignKey)},${quote(assignKey)})));`));
  assert.deepEqual(trace, { scopeAudits: 1, revokeAudits: 1, followUpAudits: 2, followUpEvents: 2 });

  console.log(JSON.stringify({ postgres, migrations, verifiedStaffInvitations: 2, scopeReplacements: trace.scopeAudits,
    staffRevocations: trace.revokeAudits, staleStaffRightsRemoved: true, openFollowUpReassigned: true, exactOwnerApprovalHistory: true,
    originalTimestampsPreserved: true, orderCompletedAfterHandoff: true, balancedHistoricalJournalPreserved: true, finalizedOwnerStatementPreserved: true,
    scope: "staff authority within one operating workspace", excluded: ["legal ownership transfer", "cross-workspace management transfer", "provider activity"] }));
});
