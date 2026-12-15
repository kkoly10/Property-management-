import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_closure_pending_signatures";
const migrationVersion = "20261215033000";
const requestTime = "2026-12-01T12:00:00.123456Z";
const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
const secretFixtureText = "Synthetic recipient attribution";
const operation = () => quote(randomUUID());
const nullable = (value) => value === null ? "null" : quote(value);
const pageCall = (organizationId, after = null, limit = 25) =>
  `get_workspace_closure_pending_signature_blockers(${quote(organizationId)},${nullable(after)},${limit})`;
const detailCall = (organizationId, documentId, deliveryId) =>
  `get_operator_document_delivery_history(${quote(organizationId)},${quote(documentId)},null,${quote(deliveryId)},25)`;

await withLocalPostgres(({ psql, postgres }) => {
  assert.equal(psql("postgres", "show listen_addresses"), "");
  psql("postgres", `create database ${database};`);
  const sql = (statement) => psql(database, statement, { script: true });
  const target = schemaMigrationPlan({ expandThrough: migrationVersion });
  const expands = target.selected.filter(({ directory }) => directory === "migrations");
  const migration = expands.at(-1);
  assert.equal(migration?.version, migrationVersion);
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: expands.at(-2).version } });

  const [owner, formerOwner, foreignOwner, organizationAdmin, recipient, otherRecipient] =
    Array.from({ length: 6 }, () => randomUUID());
  sql(`insert into auth.users(id,email,email_confirmed_at) values
    ${[owner, formerOwner, foreignOwner, organizationAdmin, recipient, otherRecipient]
      .map((id) => `(${quote(id)},${quote(`${id}@example.invalid`)},now())`).join(",")};`);
  const identity = (actorId, aal = "aal2") => `set role authenticated;
    set request.jwt.claim.sub=${quote(actorId)}; set request.jwt.claim.aal=${quote(aal)};
    set request.jwt.claims=${quote(JSON.stringify({ sub: actorId, aal }))};`;
  const actor = (actorId, call, aal) => JSON.parse(sql(`${identity(actorId, aal)} select public.${call};`) || "null");
  const readiness = (actorId, organizationId) =>
    actor(actorId, `get_organization_closure_readiness(${quote(organizationId)})`);

  function workspace(actorId, label) {
    return JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(${quote(actorId)},
      ${quote(`Synthetic signature closure ${label}`)},${quote(`signature-closure-${label}`)},'property_manager',
      'US','en-US','America/New_York',${quote(binding)},${operation()});`)).organizationId;
  }
  const organizationId = workspace(owner, "primary");
  const foreignId = workspace(foreignOwner, "foreign");
  const ownerMembership = sql(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${quote(organizationId)},${quote(formerOwner)},'org_owner','active') returning id;`);
  sql(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${quote(organizationId)},${quote(organizationAdmin)},'org_admin','active');`);

  const book = actor(owner, `create_operating_entity_and_book(${quote(organizationId)},
    'Synthetic closure signing LLC','Fixture','US','company','USD','Fixture book',${operation()})`);
  const { propertyId } = actor(owner, `create_property(${quote(organizationId)},${quote(book.operatingEntityId)},
    ${quote(book.accountingBookId)},'US_NATIONAL','Synthetic signature property','multifamily','32 Fixture Lane',
    null,'Richmond','VA','23220','US','America/New_York',${operation()})`);

  function document(orgId, title, { status = "active", property = null, versions = 1 } = {}) {
    const documentId = randomUUID();
    sql(`insert into public.documents(id,organization_id,property_id,document_type,title,status)
      values(${quote(documentId)},${quote(orgId)},${nullable(property)},'general',${quote(title)},${quote(status)});`);
    return Array.from({ length: versions }, (_, index) => {
      const versionId = randomUUID();
      const versionNumber = index + 1;
      sql(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
          mime_type,size_bytes,sha256_hex,original_filename,upload_status)
        values(${quote(versionId)},${quote(orgId)},${quote(documentId)},${versionNumber},'private-documents',
          ${quote(`fixture/${versionId}.pdf`)},'application/pdf',24,repeat('a',64),'signature-fixture.pdf','clean');`);
      return { orgId, documentId, versionId, versionNumber, title };
    });
  }

  const [firstVersion, secondVersion] = document(organizationId, "Synthetic property terms", { property: propertyId, versions: 2 });
  const [archivedVersion] = document(organizationId, "Synthetic archived terms", { property: propertyId, status: "archived" });
  const [workspaceVersion] = document(organizationId, "Synthetic workspace terms");
  const [foreignVersion] = document(foreignId, "Synthetic foreign terms");
  function delivery(version, { id = randomUUID(), status = "delivered", requested = true, expiry = "null" } = {}) {
    sql(`insert into public.document_deliveries(id,organization_id,document_version_id,recipient_user_id,delivery_channel,
        signature_requested_at,status,expires_at)
      values(${quote(id)},${quote(version.orgId)},${quote(version.versionId)},${quote(recipient)},'portal',
        ${requested ? quote(requestTime) : "null"},${quote(status)},${expiry});`);
    return { id, status, ...version };
  }

  const pending = Array.from({ length: 27 }, (_, index) => {
    const id = `11000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
    const version = index === 0 ? workspaceVersion : index === 1 ? archivedVersion : index % 2 ? firstVersion : secondVersion;
    return delivery(version, { id, status: ["queued", "sent", "delivered"][index % 3] });
  });
  const foreignDelivery = delivery(foreignVersion);
  const expired = delivery(firstVersion, { expiry: "statement_timestamp()-interval '2 days'" });
  const neverRequested = delivery(firstVersion, { requested: false });
  const failed = delivery(firstVersion, { status: "failed" });
  const revoked = delivery(firstVersion, { status: "revoked" });
  const signed = delivery(firstVersion);
  const declined = delivery(secondVersion);
  function signature(item, signer) {
    sql(`insert into public.document_signatures(organization_id,document_delivery_id,document_version_id,signer_user_id,
        signer_name,signer_email,document_sha256,intent_statement,esign_consent_version,signature_seal,verification_code,correlation_id)
      values(${quote(item.orgId)},${quote(item.id)},${quote(item.versionId)},${quote(signer)},${quote(secretFixtureText)},
        'test@example.invalid',repeat('a',64),'Synthetic intent','fixture',repeat('b',64),'synthetic',gen_random_uuid());`);
  }
  function decline(item, who) {
    sql(`insert into public.document_acknowledgements(organization_id,document_delivery_id,user_id,acknowledgement_type,evidence_hash)
      values(${quote(item.orgId)},${quote(item.id)},${quote(who)},'declined','synthetic');`);
  }
  signature(signed, recipient);
  decline(declined, recipient);
  signature(pending[2], otherRecipient);
  decline(pending[3], otherRecipient);

  const requested = actor(owner, `record_workspace_closure_action(${quote(organizationId)},null,0,'request',${operation()})`);
  const reviewed = actor(owner, `record_workspace_closure_action(${quote(organizationId)},${quote(requested.caseId)},1,
    'review',${operation()})`);
  const pauseCall = `record_workspace_intake_action(${quote(organizationId)},0,${quote(reviewed.caseId)},
    ${reviewed.caseVersion},'pause',${operation()},true)`;
  const snapshot = () => sql(`select jsonb_build_object(
    'deliveries',(select jsonb_agg(to_jsonb(d) order by d.id) from public.document_deliveries d),
    'signatures',(select jsonb_agg(to_jsonb(s) order by s.id) from public.document_signatures s),
    'acknowledgements',(select jsonb_agg(to_jsonb(a) order by a.id) from public.document_acknowledgements a),
    'closureReviews',(select jsonb_agg(to_jsonb(a) order by a.id) from private.organization_closure_actions a),
    'intakeReceipts',(select count(*) from private.workspace_intake_actions),
    'audit',(select count(*) from audit.audit_events),
    'outbox',(select count(*) from private.outbox_events),
    'jobs',(select count(*) from private.notification_jobs));`);

  const originalData = snapshot();
  const prior = readiness(owner, organizationId);
  assert.equal(prior.counts.pendingDocumentSignatures, 27);
  sql(migration.sql);
  assert.deepEqual(readiness(owner, organizationId).counts, prior.counts);

  const page = (after, limit, actorId = owner) => actor(actorId, pageCall(organizationId, after, limit));
  const first = page();
  const second = page(first.nextId);
  const expected = [...pending].reverse();
  assert.deepEqual([first.items.length, second.items.length], [25, 2]);
  assert.equal(first.total, 27);
  assert.equal(second.total, 27);
  assert.equal(first.unavailableCount, 0);
  assert.equal(second.unavailableCount, 0);
  assert.equal(first.nextId, expected[24].id);
  assert.equal(second.nextId, null);
  const items = [...first.items, ...second.items];
  assert.deepEqual(items, expected.map(({ id, documentId, title, versionNumber, status }) => ({
    deliveryId: id, documentId, documentTitle: title, versionNumber, status,
    requestedAt: "2026-12-01T12:00:00.123456+00:00", expiresAt: null,
  })));
  assert.ok(!JSON.stringify([first, second]).includes(secretFixtureText));

  for (const { documentId, id, title, versionNumber } of [pending[0], pending[1], pending[2]]) {
    const exact = actor(owner, detailCall(organizationId, documentId, id));
    assert.equal(exact.documentTitle, title);
    assert.equal(exact.items.length, 1);
    assert.equal(exact.items[0].deliveryId, id);
    assert.equal(exact.items[0].versionNumber, versionNumber);
  }
  assert.equal(actor(owner, detailCall(organizationId, workspaceVersion.documentId, pending[2].id)), null);
  assert.equal(actor(owner, detailCall(organizationId, foreignVersion.documentId, foreignDelivery.id)), null);
  assert.deepEqual(page(undefined, 1, formerOwner).items, first.items.slice(0, 1));
  assert.equal(actor(foreignOwner, pageCall(foreignId)).total, 1);

  for (const omitted of [signed, declined, expired, neverRequested, revoked, failed, foreignDelivery]) {
    assert.throws(() => page(omitted.id), /CLOSURE_SIGNATURE_CURSOR_UNAVAILABLE/);
  }
  assert.throws(() => page(null, 26), /INVALID_CLOSURE_SIGNATURE_PAGE/);
  assert.throws(() => page(null, null), /INVALID_CLOSURE_SIGNATURE_PAGE/);
  assert.throws(() => actor(owner, pageCall(organizationId, null, 0), "aal1"), /MFA_REQUIRED/);
  assert.throws(() => actor(organizationAdmin, pageCall(organizationId)), /WORKSPACE_OWNER_REQUIRED/);
  assert.throws(() => actor(foreignOwner, pageCall(organizationId)), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => sql(`${identity(owner)} set crecy.active_organization_id=${quote(foreignId)};
    select public.${pageCall(organizationId)};`), /ORGANIZATION_SCOPE_DENIED/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${pageCall(organizationId)};`), /permission denied/);
  }
  assert.throws(() => sql(`${identity(owner)}
    select * from private.workspace_pending_document_signatures(${quote(organizationId)},statement_timestamp());`), /permission denied/);

  // A fixture-only permission change demonstrates that the pause continues seeing every blocker.
  const [restrictedCount, restrictedPage, restrictedDetail] = sql(`begin;
    delete from public.role_permissions where role_code='org_owner' and permission_code in ('*','documents.manage');
    insert into public.role_permissions(role_code,permission_code) values('org_owner','organization.manage') on conflict do nothing;
    ${identity(owner)}
    select public.get_organization_closure_readiness(${quote(organizationId)})->'counts'->'pendingDocumentSignatures';
    select public.${pageCall(organizationId)};
    select to_jsonb(public.${detailCall(organizationId, workspaceVersion.documentId, pending[0].id)}) is null;
    rollback;`).split("\n");
  assert.equal(Number(restrictedCount), 27);
  assert.deepEqual(JSON.parse(restrictedPage), { organizationId, items: [], total: 0, unavailableCount: 27, nextId: null });
  assert.equal(restrictedDetail, "t");
  assert.throws(() => actor(owner, pauseCall), /WORKSPACE_INTAKE_OCCUPANCY_BLOCKED/);
  assert.equal(snapshot(), originalData, "Expansion, reads and refused pause preserve receipts and records.");

  sql(`update public.document_deliveries set expires_at=statement_timestamp()-interval '1 second'
    where organization_id=${quote(organizationId)} and id=${quote(first.nextId)};`);
  const afterExpiry = snapshot();
  assert.equal(readiness(owner, organizationId).counts.pendingDocumentSignatures, 26);
  assert.throws(() => page(first.nextId), /CLOSURE_SIGNATURE_CURSOR_UNAVAILABLE/);
  assert.equal(page().total, 26);
  assert.equal(snapshot(), afterExpiry);

  const ownerVersion = sql(`select version from public.organization_memberships where id=${quote(ownerMembership)};`);
  actor(owner, `revoke_staff_membership(${quote(ownerMembership)},${ownerVersion},'Synthetic owner authority removed',${operation()})`);
  const afterRevocation = snapshot();
  assert.throws(() => page(undefined, 1, formerOwner), /ORGANIZATION_SCOPE_DENIED|WORKSPACE_OWNER_REQUIRED/);
  assert.equal(page().total, 26);
  assert.equal(snapshot(), afterRevocation);

  console.log(JSON.stringify({ postgres, baseline, target: { counts: target.counts, sha256: target.sha256 },
    migrationSha256: migration.sqlSha256, pageSizes: [25, 2], canonicalCounts: [27, 26], unavailableCount: 27,
    exactArchivedAndWorkspaceDeliveries: true, staleCursorAndRevokedOwnerDenied: true, noReadEffects: true,
    pauseStillBlocked: true, beforeAfterUpgradeEqual: true }));
});
