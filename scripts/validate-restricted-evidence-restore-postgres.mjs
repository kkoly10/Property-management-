import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isCliEntrypoint } from "./is-cli-entrypoint.mjs";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { prepareRentalEvidencePostgresWorkspace } from "./rental-evidence-postgres-fixture.mjs";

const bucket = "private-rental-evidence";
const database = "crecy_restore_fixture";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const row = (run, expression) => JSON.parse(run(`select to_jsonb(t) from (${expression}) t;`));

function evidencePath(storage, { organizationId, applicationId, fileId, objectKey }) {
  assert.ok([organizationId, applicationId, fileId].every((value) => typeof value === "string" && uuid.test(value)));
  assert.equal(objectKey, [organizationId, applicationId, fileId].join("/"));
  assert.equal(realpathSync(storage), storage);
  const directory = join(storage, bucket, organizationId, applicationId);
  return { directory, file: join(directory, fileId) };
}

export function verifyRestrictedEvidenceBytes(storage, evidence) {
  const { file } = evidencePath(storage, evidence);
  assert.ok(lstatSync(file).isFile(), "Restricted backup object must be a regular file.");
  assert.equal(realpathSync(file), file, "Restricted backup object path must remain unchanged.");
  const bytes = readFileSync(file);
  assert.equal(bytes.byteLength, evidence.sizeBytes);
  assert.equal(sha256(bytes), evidence.sha256);
  return { bucket, sizeBytes: bytes.byteLength, sha256: evidence.sha256 };
}

function syntheticPdf() {
  const content = "BT /F1 14 Tf 12 34 Td (Synthetic restore fixture) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(pdf + `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

function privatePsql(runtime, binaryDirectory, dataDirectory) {
  const socket = join(runtime, "socket");
  assert.equal(realpathSync(socket), socket);
  const control = lstatSync(join(socket, ".s.PGSQL.5432"));
  assert.ok(control.isSocket(), "Expected an owned Unix PostgreSQL socket.");
  assert.equal(control.uid, process.getuid());
  const env = { PATH: process.env.PATH, LC_ALL: "C.UTF-8", TZ: "Etc/UTC" };
  const psql = join(realpathSync(binaryDirectory), "psql");
  const run = (sql) => {
    const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-h", socket, "-p", "5432",
      "-U", "postgres", "-d", database, "-f", "-"], { input: sql, encoding: "utf8", env, timeout: 15_000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr.trim());
    return result.stdout.trim();
  };
  const location = row(run, `select current_setting('data_directory') as directory,
    current_setting('listen_addresses') as listen, inet_server_port() as tcp,
    current_setting('server_version') as version, current_database() as database`);
  assert.equal(location.directory, join(runtime, dataDirectory));
  assert.equal(location.listen, "");
  assert.equal(location.tcp, null);
  assert.match(location.version, /^17\./);
  assert.equal(location.database, database);
  return run;
}

function asActorSql(user, aal) {
  assert.match(user, uuid);
  assert.ok(aal === "aal1" || aal === "aal2");
  const claims = { sub: user, aal,
    amr: [{ method: aal === "aal2" ? "totp" : "password", timestamp: Math.floor(Date.now() / 1000) }] };
  return `set local role authenticated;
    set local request.jwt.claim.sub=${quote(user)};
    set local request.jwt.claims=${quote(JSON.stringify(claims))};`;
}

const applicantCommand = (run, actor, expression) => JSON.parse(run(
  `begin; ${asActorSql(actor, "aal2")} select to_jsonb(public.${expression}); commit;`,
));
const workerCommand = (run, expression) => JSON.parse(run(
  `begin; set local role service_role; select to_jsonb(public.${expression}); commit;`,
));

function providerCounts(run) {
  return row(run, `select
    (select count(*) from public.provider_connections) as "providerConnections",
    (select count(*) from private.provider_webhook_events) as "paymentWebhooks",
    (select count(*) from private.platform_billing_events) as "billingWebhooks",
    (select count(*) from private.resend_notification_events) as "mailEvents",
    (select count(*) from private.notification_deliveries) as "notificationDeliveries"`);
}

function snapshot(run, evidence) {
  return row(run, `select to_jsonb(f) as file, to_jsonb(p) as packet, to_jsonb(s) as "storageObject"
    from private.rental_application_evidence_files f
    join private.rental_application_evidence_packets p
      on p.application_id=f.application_id and p.organization_id=f.organization_id
    join storage.objects s on s.bucket_id=${quote(bucket)} and s.name=f.object_key
    where f.id=${quote(evidence.fileId)} and f.organization_id=${quote(evidence.organizationId)}`);
}

function verifyAccess(run, evidence) {
  const { organizationId, applicationId, unitId, fileId, reference, applicantId, reviewerId, outsiderId } = evidence;
  const applicantArgs = `${quote(reference)},null,null,null,${quote(fileId)}`;
  const reviewerArgs = `null,${[organizationId, applicationId, unitId, fileId].map(quote).join(",")}`;
  const authorize = (actor, aal, args) => JSON.parse(run(`begin; ${asActorSql(actor, aal)}
    select public.authorize_rental_evidence_file(${args}); rollback;`));
  const expected = { objectKey: evidence.objectKey, contentType: "application/pdf",
    sha256: evidence.sha256, sizeBytes: evidence.sizeBytes };
  assert.deepEqual(authorize(applicantId, "aal2", applicantArgs), expected);
  assert.deepEqual(authorize(reviewerId, "aal2", reviewerArgs), expected);
  assert.throws(() => authorize(reviewerId, "aal1", reviewerArgs), /EVIDENCE_RECENT_MFA_REQUIRED/);
  assert.throws(() => authorize(outsiderId, "aal2", applicantArgs), /EVIDENCE_UNAVAILABLE/);
  assert.throws(() => authorize(outsiderId, "aal2", reviewerArgs), /ORGANIZATION_SCOPE_DENIED|EVIDENCE_UNAVAILABLE/);
  const directObjects = (actor) => run(`begin; ${asActorSql(actor, "aal2")} select count(*)
    from storage.objects where bucket_id=${quote(bucket)} and name=${quote(evidence.objectKey)}; rollback;`);
  assert.equal(directObjects(applicantId), "0");
  assert.equal(directObjects(reviewerId), "0");
}

function seed(run, storage) {
  const previousProviders = providerCounts(run);
  const label = randomUUID().slice(0, 12);
  const scope = prepareRentalEvidencePostgresWorkspace(run, (call) => workerCommand(run, call), label);
  scope.seedPacket();
  const ids = row(run, `select a.id as "applicationId", a.organization_id as "organizationId",
    a.unit_id as "unitId", a.listing_id as "listingId", a.public_reference as reference,
    e.applicant_user_id as "applicantId",e.reviewer_user_id as "reviewerId",
    p.notice_version as "noticeVersion",p.notice_text as "notice"
    from public.rental_applications a
    join private.rental_application_evidence_packets e on e.application_id=a.id and e.organization_id=a.organization_id
    join private.rental_application_evidence_policies p on p.id=e.policy_id
    where a.organization_id=${scope.org}`);
  const other = prepareRentalEvidencePostgresWorkspace(run, (call) => workerCommand(run, call), `${label}-neighbor`);
  const outsiderId = row(run, `select ${other.owner}::uuid as id`).id;
  const requirementsVersion = randomUUID();
  const requirements = quote(JSON.stringify({ requirementsVersion, criteriaText: "Synthetic identity check",
    requiredDocumentTypes: ["identity"], acceptedAlternatives: "" }));
  run(`update public.rental_listings set application_requirements=${requirements}::jsonb where id=${quote(ids.listingId)};
    update private.rental_application_evidence_packets set requirements=${requirements}::jsonb
      where application_id=${quote(ids.applicationId)} and organization_id=${quote(ids.organizationId)};`);
  const pdf = syntheticPdf();
  const fileId = randomUUID();
  const digest = sha256(pdf);
  const reference = quote(ids.reference);
  const draft = applicantCommand(run, ids.applicantId, `save_rental_application_evidence_draft(${reference},1,
    null,null,null,'{}',${quote(ids.noticeVersion)},${quote(sha256(ids.notice))})`);
  assert.equal(draft.consented, true);
  const grant = applicantCommand(run, ids.applicantId, `start_rental_application_evidence_upload(${reference},${draft.version},
    ${quote(fileId)},'identity','application/pdf',${pdf.byteLength},${quote(digest)})`);
  assert.equal(grant.id, fileId);
  const evidence = {
    organizationId: ids.organizationId, applicationId: ids.applicationId, unitId: ids.unitId,
    reference: ids.reference, applicantId: ids.applicantId, reviewerId: ids.reviewerId, outsiderId, fileId,
    objectKey: grant.objectKey, sizeBytes: pdf.byteLength, sha256: digest,
  };
  const { directory, file } = evidencePath(storage, evidence);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assert.equal(realpathSync(directory), directory);
  writeFileSync(file, pdf, { mode: 0o600, flag: "wx" });
  run(`begin; ${asActorSql(ids.applicantId, "aal2")}
    insert into storage.objects(bucket_id,name,owner_id) values
      (${quote(bucket)},${quote(grant.objectKey)},${quote(ids.applicantId)}); commit;`);
  assert.equal(workerCommand(run, `finish_rental_application_evidence_upload(${quote(ids.applicantId)},${quote(fileId)},
    ${pdf.byteLength},${quote(digest)})`).status, "quarantined");
  const claim = quote(randomUUID());
  const picked = workerCommand(run, `claim_rental_evidence_scan_batch(${claim},1,${quote(fileId)})`);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].id, fileId);
  assert.equal(workerCommand(run, `settle_rental_evidence_scan(${claim},${quote(fileId)},'clean',${quote(digest)})`), true);
  assert.equal(applicantCommand(run, ids.applicantId, `submit_rental_application_evidence(${reference},${draft.version},
    true,${quote(requirementsVersion)})`).status, "submitted");
  const native = snapshot(run, evidence);
  assert.equal(native.file.status, "clean");
  assert.deepEqual(providerCounts(run), previousProviders);
  verifyAccess(run, evidence);
  assert.deepEqual(snapshot(run, evidence), native);
  verifyRestrictedEvidenceBytes(storage, evidence);
  return { evidence, native, providerCounts: previousProviders };
}

function main([phase, workDirectory, postgresBin, ...rest]) {
  assert.ok(["seed", "verify-snapshot", "verify-restored"].includes(phase) && workDirectory && postgresBin && !rest.length,
    "Use seed|verify-snapshot|verify-restored <owned native runtime> <PostgreSQL bin>.");
  const runtime = realpathSync(workDirectory);
  assert.match(runtime, /^\/dev\/shm\/phys[0-9]{3}\.[A-Za-z0-9]{8}$/);
  assert.equal(runtime, workDirectory);
  const restored = phase === "verify-restored";
  const storage = join(runtime, restored ? "restored-storage" : "snapshot-storage");
  const manifest = join(runtime, "restricted-evidence-fixture.json");
  const run = privatePsql(runtime, postgresBin, restored ? "restored-pg" : "upgraded-pg");
  if (phase === "seed") {
    assert.throws(() => lstatSync(manifest), { code: "ENOENT" });
    writeFileSync(manifest, JSON.stringify(seed(run, storage), null, 2) + "\n", { mode: 0o600, flag: "wx" });
  }
  const expected = JSON.parse(readFileSync(manifest, "utf8"));
  const bytes = verifyRestrictedEvidenceBytes(storage, expected.evidence);
  const native = snapshot(run, expected.evidence);
  assert.deepEqual(native, expected.native);
  verifyAccess(run, expected.evidence);
  assert.deepEqual(snapshot(run, expected.evidence), native);
  assert.deepEqual(providerCounts(run), expected.providerCounts);
  console.log(JSON.stringify({ phase, ...bytes, fileId: expected.evidence.fileId,
    applicationId: expected.evidence.applicationId, organizationId: expected.evidence.organizationId,
    nativeMetadataMatched: true, authorizedApplicantAndReviewer: true, deniedAal1AndOtherWorkspace: true,
    noDirectStorageListing: true, providerCounters: expected.providerCounts }, null, 2));
}

if (isCliEntrypoint(import.meta.url)) main(process.argv.slice(2));
