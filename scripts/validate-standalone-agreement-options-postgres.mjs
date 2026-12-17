import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const configuredCap = Number(readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8").match(/^max_rows\s*=\s*(\d+)/m)?.[1]);
assert.equal(configuredCap, 1000);
const nullable = (value) => value === null ? "null" : quote(value);
const noScope = { items: [], total: 0, nextId: null, selected: null, invalidCursor: false, scopeUnavailable: true };
const pageSize = 25;
const currentPdfMigration = "20261204022770";

function session(connect, database) {
  const child = connect(database);
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  child.stdin.on("error", () => {});
  return {
    send(statement) { child.stdin.write(`${statement}\n`); },
    async until(marker) {
      for (let attempt = 0; attempt < 180; attempt += 1) {
        if (output.includes(marker)) return output.split(marker)[0];
        if (child.exitCode !== null) break;
        await pause(25);
      }
      throw new Error(`Expected ${marker} in the disposable PostgreSQL transaction. ${errors.slice(-400)}`);
    },
    get errors() { return errors; },
    close() { if (child.exitCode === null) child.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const database = "crecy_standalone_agreement_options";
  psql("postgres", `create database ${database}`);
  const { selected, counts, sha256 } = schemaMigrationPlan();
  const migrationIndex = selected.findIndex(({ version }) => version === currentPdfMigration);
  assert.ok(migrationIndex > 0, "The current standalone PDF migration is missing.");
  const { counts: pdfUpgradeCounts, sha256: pdfUpgradeSha256 } = schemaMigrationPlan({ expandThrough: currentPdfMigration });
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[migrationIndex - 1].version } });
  const { sql, actor, command, org, book, primaryProperty, separateProperty, admin, predecessor, resident, episode } =
    prepareMaintenancePostgresFixture(psql, database);
  const primary = quote(primaryProperty);
  const second = quote(separateProperty);
  const lateProperty = { id: randomUUID(), name: "ZZ Exact Review Property" };
  const lateUnit = { id: randomUUID(), code: "ZZ-Exact-Review-Unit", propertyId: primaryProperty,
    property: sql(`select name from public.properties where id=${primary};`) };
  const otherUnitId = randomUUID();
  const caseTiedUnits = [randomUUID(), randomUUID()];
  const home = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(admin.id)},'Self-managing agreement fixture',${quote(`self-agreement-picker-${admin.id.slice(0, 8)}`)},
    'self_managing','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',
    'standalone-agreement-picker-self-managing');`)).organizationId);
  const homeBook = command(admin, `create_operating_entity_and_book(
    ${home},'Agreement fixture LLC','Agreement fixture','US','company','USD','Self-managing agreement book',${quote(randomUUID())})`);
  const homePropertyId = command(admin, `create_property(${home},${quote(homeBook.operatingEntityId)},${quote(homeBook.accountingBookId)},
    'US_NATIONAL','Self-managed agreement home','single_family','71 Fixture Park',null,'Richmond','VA','23220','US','America/New_York',
    ${quote(randomUUID())})`).propertyId;
  const homeUnitId = command(admin, `create_unit(${home},${quote(homePropertyId)},null,'Home','Fixture rental',1,1,700,${quote(randomUUID())})`).unitId;

  sql(`insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      name,property_type,country_code,address_line1,time_zone,status)
    select fixture.id,p.organization_id,p.operating_entity_id,p.accounting_book_id,p.country_profile_id,
      fixture.name,p.property_type,p.country_code,'42 Agreement Fixture Road',p.time_zone,p.status
    from public.properties p cross join (
      select gen_random_uuid() as id,'A Tied Review Property' as name from generate_series(1,51)
      union all select ${quote(lateProperty.id)}::uuid,${quote(lateProperty.name)}
    ) fixture where p.id=${primary};
    insert into public.units(organization_id,property_id,unit_code)
      select ${org},${primary},'A-'||lpad(n::text,4,'0') from generate_series(1,51) s(n);
    insert into public.units(id,organization_id,property_id,unit_code) values
      (${quote(lateUnit.id)},${org},${primary},${quote(lateUnit.code)}),
      (${quote(caseTiedUnits[0])},${org},${primary},'Same'),(${quote(caseTiedUnits[1])},${org},${primary},'same'),
      (${quote(otherUnitId)},${org},${second},'Private other property');
    with parents as (
      insert into public.documents(organization_id,property_id,unit_id,document_type,title)
        select ${org},${primary},${quote(lateUnit.id)},'rental_agreement_source','A Tied Agreement PDF' from generate_series(1,51)
      returning id
    ) insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      select ${org},id,1,'private-documents','fixtures/opaque/'||id::text||'.pdf','application/pdf',124,repeat('a',64),
        'synthetic-tied.pdf','clean' from parents;
    with unrelated as (
      insert into public.documents(organization_id,property_id,document_type,title)
        select ${org},${second},'property_record','Unrelated property reference '||n from generate_series(1,${configuredCap}) s(n)
      returning id
    ) insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,upload_status)
      select ${org},id,v.number,'private-documents','fixtures/opaque/'||id::text||'-'||v.number||'.pdf','application/pdf',124,repeat('b',64),
        'unrelated-reference.pdf','clean' from unrelated cross join (values (1),(2)) v(number);`);

  function prepareVersion(workspace, documentId, version, uploadStatus, mime = "application/pdf", filename = "fixture-agreement.pdf",
    digest = "c".repeat(64), sizeBytes = 124) {
    const id = randomUUID();
    const insert = `insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,upload_status)
      values(${quote(id)},${workspace},${quote(documentId)},${version},'private-documents',${quote(`fixtures/opaque/${id}`)},
        ${quote(mime)},${sizeBytes},${quote(digest)},${quote(filename)},${quote(uploadStatus)});`;
    return { id, insert };
  }
  function insertVersion(...args) {
    const { id, insert } = prepareVersion(...args);
    sql(insert);
    return id;
  }
  function source({ workspace = org, propertyId = primaryProperty, unitId = lateUnit.id, type = "rental_agreement_source",
    status = "active", title, filename = "fixture-agreement.pdf", uploadStatus = "clean", mime = "application/pdf", tenancyId = null,
    digest, sizeBytes }) {
    const documentId = randomUUID();
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,status,tenancy_id)
      values(${quote(documentId)},${workspace},${quote(propertyId)},${nullable(unitId)},${quote(type)},${quote(title)},
        ${quote(status)},${nullable(tenancyId)});`);
    const id = insertVersion(workspace, documentId, 1, uploadStatus, mime, filename, digest, sizeBytes);
    return { id, documentId, propertyId, unitId, title, version: 1, filename };
  }
  const legacy = source({ unitId: null, title: "ZZ Exact Property-wide Agreement", filename: "Archived wording for review.pdf" });
  const unitSource = source({ title: "Unit-specific agreement PDF" });
  const modernHome = source({ workspace: home, propertyId: homePropertyId, unitId: homeUnitId, title: "Self-managed agreement PDF" });
  const superseded = source({ title: "Earlier clean agreement" });
  const current = insertVersion(org, superseded.documentId, 2, "quarantined");
  const otherProperty = source({ propertyId: separateProperty, unitId: otherUnitId, title: "Other property private agreement" });
  const otherUnit = source({ unitId: caseTiedUnits[0], title: "Other unit private agreement" });
  const wrongType = source({ type: "signed_lease", title: "Existing signed lease" });
  const wrongFormat = source({ mime: "image/jpeg", title: "Unusable format" });
  const archived = source({ status: "archived", title: "Archived agreement source" });
  const attached = source({ unitId: null, title: "Previously attached agreement source", tenancyId: episode.tenancyId });

  const request = (kind, { propertyId = null, unitId = null, query = "", after = null, selected = null, limit = pageSize, workspace = org } = {}) =>
    `get_standalone_agreement_issue_options_page(${workspace},${quote(kind)},${nullable(propertyId)},${nullable(unitId)},
      ${quote(query)},${nullable(after)},${nullable(selected)},${limit})`;
  const read = (kind, args, who = admin, level = "aal2") => command(who, request(kind, args), level);
  const unitScope = { propertyId: primaryProperty };
  const pdfScope = { ...unitScope, unitId: lateUnit.id };

  // The old version query ordered all workspace versions before filtering parents in the app.
  const oldVersionIds = actor(admin, `select id from public.document_versions where organization_id=${org}
    order by version_number desc limit ${configuredCap};`, "aal2").split("\n");
  assert.equal(oldVersionIds.length, configuredCap);
  assert.ok(!oldVersionIds.includes(legacy.id));
  assert.ok(!oldVersionIds.includes(unitSource.id));
  assert.equal(Number(actor(admin, `select count(*) from public.documents where organization_id=${org} and id=${quote(legacy.documentId)};`, "aal2")), 1);

  function walk(kind, args, expected) {
    const ids = [];
    let after = null;
    let pages = 0;
    do {
      const page = read(kind, { ...args, after });
      assert.equal(page.total, expected.length);
      assert.equal(page.scopeUnavailable, false);
      assert.equal(page.invalidCursor, false);
      assert.ok(page.items.length > 0 && page.items.length <= pageSize);
      ids.push(...page.items.map(({ id }) => id));
      after = page.nextId;
      pages += 1;
    } while (after && pages < 5);
    assert.equal(after, null);
    assert.deepEqual(ids, expected);
    return { count: ids.length, pages };
  }
  const properties = walk("properties", {}, sql(`select id from public.properties where organization_id=${org}
    order by lower(name),id;`).split("\n"));
  const units = walk("units", unitScope, sql(`select id from public.units where organization_id=${org}
    and property_id=${primary} order by lower(unit_code),id;`).split("\n"));
  const documents = walk("documents", pdfScope, sql(`select v.id from public.documents d join public.document_versions v on v.document_id=d.id
    where d.organization_id=${org} and (d.title='A Tied Agreement PDF' or d.id in (${quote(legacy.documentId)},${quote(unitSource.documentId)}))
    order by lower(d.title),v.id;`).split("\n"));
  const propertyPage = read("properties", { query: "Tied", selected: lateProperty.id });
  assert.equal(propertyPage.total, 51);
  assert.deepEqual(propertyPage.selected, lateProperty);
  const unitPage = read("units", { ...unitScope, query: "  SaMe  ", selected: lateUnit.id });
  assert.deepEqual(unitPage.items.map(({ id }) => id), caseTiedUnits.toSorted());
  assert.deepEqual(unitPage.selected, lateUnit);
  const page = read("documents", { ...pdfScope, query: "NO MATCH", selected: legacy.id });
  assert.deepEqual(page, { items: [], total: 0, nextId: null, selected: legacy, invalidCursor: false, scopeUnavailable: false });
  assert.deepEqual(read("documents", { ...pdfScope, query: " wording FOR review " }).items, [legacy]);
  assert.deepEqual(read("documents", { ...pdfScope, unitId: caseTiedUnits[1], query: "Exact Property" }).items, [legacy]);
  assert.deepEqual(read("documents", { ...pdfScope, query: "Exact Property", after: unitSource.id }), {
    items: [], total: 1, nextId: null, selected: null, invalidCursor: true, scopeUnavailable: false,
  });
  for (const { id } of [superseded, { id: current }, modernHome, otherProperty, otherUnit, wrongType, wrongFormat, archived, attached]) {
    assert.deepEqual(read("documents", { ...pdfScope, selected: id, after: id }), {
      items: [], total: documents.count, nextId: null, selected: null, invalidCursor: true, scopeUnavailable: false,
    });
  }
  assert.deepEqual(read("documents", { ...pdfScope, unitId: otherUnitId, selected: otherProperty.id }), noScope);
  assert.deepEqual(read("units", { propertyId: homePropertyId, selected: homeUnitId }), noScope);
  assert.deepEqual(read("documents", { workspace: home, propertyId: homePropertyId, unitId: homeUnitId }).items, [modernHome]);
  assert.equal(actor(admin, `begin read only; select public.${request("documents", { ...pdfScope, selected: legacy.id })}
    -> 'selected' ->> 'id'; commit;`, "aal2"), legacy.id);
  assert.throws(() => read("properties", {}, admin, "aal1"), /MFA_REQUIRED/);
  assert.throws(() => read("properties", {}, predecessor, "aal1"), /AGREEMENT_ISSUE_FORBIDDEN/);
  assert.throws(() => read("units", unitScope, predecessor), /AGREEMENT_ISSUE_FORBIDDEN/);
  assert.throws(() => read("properties", {}, resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => read("properties", { workspace: quote(randomUUID()) }), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(admin, `begin; select set_config('crecy.active_organization_id',${org},true);
    select public.${request("properties", { workspace: home })}; commit;`, "aal2"), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => read("documents", unitScope), /INVALID_AGREEMENT_ISSUE_OPTIONS_REQUEST/);
  assert.throws(() => read("properties", { limit: 501 }), /INVALID_AGREEMENT_ISSUE_OPTIONS_REQUEST/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${request("properties")};`), /permission denied/);
  }

  // Issuance is separate from tenancy activation, with no accounting-book prerequisite.
  sql(`update public.accounting_books set status='restricted' where id=${book};`);
  assert.deepEqual(read("documents", { ...pdfScope, selected: legacy.id }).selected, legacy);
  const agreementId = randomUUID();
  const issue = (id, version, emails = [resident.email]) => `issue_rental_agreement(${org},${quote(id)},${quote(lateUnit.id)},${quote(version)},
    array[${emails.map(quote).join(",")}]::text[],14,true)`;
  const originalIssue = issue(agreementId, legacy.id);
  const artifacts = (id, renter = resident) => command(renter, `get_rental_agreement_artifacts(${quote(id)},null)`, "aal1");
  const pinned = (id) => sql(`select source_version_id from private.rental_agreements where id=${quote(id)};`);
  const mailCountBefore = sql(`select count(*) from private.notification_jobs where organization_id=${org};`);
  assert.deepEqual(command(admin, originalIssue), { agreementId, status: "open", replayed: false });
  const originalArtifacts = artifacts(agreementId);
  const originalSigners = sql(`select jsonb_agg(to_jsonb(s) order by s.user_id) from private.rental_agreement_signers s
    where s.agreement_id=${quote(agreementId)};`);
  assert.equal(originalArtifacts.source.versionId, legacy.id);
  const newer = insertVersion(org, legacy.documentId, 2, "quarantined");
  sql(selected[migrationIndex].sql);

  assert.equal(read("documents", { ...pdfScope, selected: legacy.id }).selected, null);
  const freshId = randomUUID();
  for (const status of ["quarantined", "rejected", "deleted"]) {
    sql(`update public.document_versions set upload_status=${quote(status)} where id=${quote(newer)};`);
    for (const version of [legacy.id, newer]) {
      assert.throws(() => command(admin, issue(freshId, version)), /AGREEMENT_SOURCE_UNAVAILABLE/);
    }
  }
  assert.equal(pinned(freshId), "");
  assert.equal(sql(`select count(*) from audit.audit_events where resource_id=${quote(freshId)};`), "0");
  assert.equal(sql(`select count(*) from private.outbox_events where aggregate_id=${quote(freshId)};`), "0");
  assert.deepEqual(command(admin, originalIssue), { agreementId, status: "open", replayed: true });
  assert.throws(() => command(admin, issue(agreementId, newer)), /IDEMPOTENCY_CONFLICT/);
  assert.equal(pinned(agreementId), legacy.id);
  assert.deepEqual(artifacts(agreementId), originalArtifacts);
  assert.equal(sql(`select jsonb_agg(to_jsonb(s) order by s.user_id) from private.rental_agreement_signers s
    where s.agreement_id=${quote(agreementId)};`), originalSigners);
  assert.equal(sql(`select count(*) from private.outbox_events where aggregate_id=${quote(agreementId)} and event_type='rental_agreement.issued';`), "1");

  const clean = insertVersion(org, legacy.documentId, 3, "clean");
  assert.equal(read("documents", { ...pdfScope, selected: clean }).selected.id, clean);
  assert.throws(() => command(admin, issue(freshId, legacy.id)), /AGREEMENT_SOURCE_UNAVAILABLE/);
  assert.deepEqual(command(admin, issue(freshId, clean)), { agreementId: freshId, status: "open", replayed: false });
  assert.equal(pinned(freshId), clean);
  assert.deepEqual(artifacts(agreementId), originalArtifacts);

  // Preserve the staged PDF assertions above, then run the races against the current schema.
  const laterExpands = selected.slice(migrationIndex + 1).filter(({ directory }) => directory === "migrations");
  for (const migration of laterExpands) sql(migration.sql);

  async function begin(connection, { owner = false, repeatableRead = false } = {}) {
    const credentials = owner ? `set local role authenticated; set local request.jwt.claim.sub=${quote(admin.id)};
      set local request.jwt.claim.aal='aal2';` : "";
    connection.send(`\\set ON_ERROR_STOP off\nbegin${repeatableRead ? " isolation level repeatable read" : ""};
      set local statement_timeout='12s'; ${credentials} select 'PID='||pg_backend_pid();\n\\echo READY`);
    return Number((await connection.until("READY")).match(/PID=(\d+)/)[1]);
  }
  async function assertWaiting(waiter, holder, resource = "the document lock") {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (sql(`select ${holder}=any(pg_blocking_pids(${waiter}));`) === "t") return;
      await pause(25);
    }
    throw new Error(`The concurrent commands did not serialize on ${resource}.`);
  }
  async function race(uploadFirst, repeatableRead = false) {
    const sourcePdf = source({ title: "Synthetic standalone upload-order review" });
    const replacement = prepareVersion(org, sourcePdf.documentId, 2, "quarantined");
    const id = randomUUID();
    const request = issue(id, sourcePdf.id);
    const upload = session(connect, database);
    const issuer = session(connect, database);
    try {
      const uploadPid = await begin(upload);
      const issuePid = await begin(issuer, { owner: true, repeatableRead });
      const first = uploadFirst ? upload : issuer;
      const second = uploadFirst ? issuer : upload;

      first.send(`${uploadFirst ? replacement.insert : `select public.${request};`}\n\\echo FIRST_READY`);
      const firstOutput = await first.until("FIRST_READY");
      assert.equal(first.errors, "");
      second.send(`${uploadFirst ? `select public.${request};` : replacement.insert}\n\\echo SECOND_READY`);
      await assertWaiting(uploadFirst ? issuePid : uploadPid, uploadFirst ? uploadPid : issuePid);
      first.send("commit;\n\\echo FIRST_COMMITTED");
      await first.until("FIRST_COMMITTED");
      await second.until("SECOND_READY");

      if (uploadFirst) {
        assert.match(issuer.errors, repeatableRead ? /could not serialize access/ : /AGREEMENT_SOURCE_UNAVAILABLE/);
        assert.equal(pinned(id), "");
      } else {
        assert.equal(upload.errors, "");
        upload.send("commit;\n\\echo UPLOAD_COMMITTED");
        await upload.until("UPLOAD_COMMITTED");
        assert.deepEqual(JSON.parse(firstOutput.split("\n").find((line) => line.startsWith("{"))), { agreementId: id, status: "open", replayed: false });
        assert.deepEqual(command(admin, request), { agreementId: id, status: "open", replayed: true });
        assert.equal(pinned(id), sourcePdf.id);
        assert.equal(artifacts(id).source.versionId, sourcePdf.id);
        assert.equal(sql(`select upload_status from public.document_versions where id=${quote(replacement.id)};`), "quarantined");
      }
    } finally {
      upload.close();
      issuer.close();
    }
  }
  await race(true);
  await race(false);
  await race(true, true);
  assert.equal(sql(`select count(*) from private.notification_jobs where organization_id=${org};`), mailCountBefore);

  async function exerciseSignatures() {
    const lessees = ["first", "second"].map((label) => ({ id: randomUUID(), email: `${label}-concurrent-lessee@example.invalid`, name: `Synthetic ${label} lessee` }));
    sql(`insert into auth.users(id,email,email_confirmed_at) values ${lessees.map(({ id, email }) => `(${quote(id)},${quote(email)},now())`).join(",")};`);
    const bytes = Buffer.from("%PDF-1.4\n% Synthetic concurrent standalone signature evidence\n%%EOF\n");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const pdf = source({ title: "Synthetic concurrent signing source", digest, sizeBytes: bytes.length });
    const id = randomUUID();
    const envelope = quote(id);
    const disclosure = sql("select private.agreement_disclosure_version();");
    const intent = "I have read and agree to this document, and I intend my electronic signature to bind me to it.";
    const sign = (signer, name = signer.name) => `select public.sign_rental_agreement(${quote(signer.id)},${envelope},${quote(pdf.id)},${quote(digest)},
      ${quote(name)},${quote(disclosure)},true,true);`;
    const signAsServer = (signer) => JSON.parse(sql(`set role service_role; ${sign(signer)}`));
    const landlord = { ...admin, name: "Synthetic landlord" };
    const summary = () => command(lessees[0], `get_rental_agreement(${envelope},null)`, "aal1");
    const deliveries = () => sql(`select jsonb_build_array((select count(*) from private.notification_deliveries),
      (select count(*) from private.resend_notification_events));`);
    const deliveryBaseline = deliveries();
    assert.deepEqual(command(admin, issue(id, pdf.id, lessees.map(({ email }) => email))), { agreementId: id, status: "open", replayed: false });
    const ownerReceipt = signAsServer(landlord);
    assert.equal(ownerReceipt.status, "open");
    assert.equal(summary().requiredCount, 3);

    const [first, second] = [session(connect, database), session(connect, database)];
    const receipt = (output) => JSON.parse(output.split("\n").find((line) => line.startsWith("{")));
    let firstReceipt;
    let secondReceipt;
    try {
      const firstPid = await begin(first);
      const secondPid = await begin(second);
      assert.notEqual(firstPid, secondPid);
      first.send(`set local role service_role; ${sign(lessees[0])}\n\\echo FIRST_SIGNED`);
      firstReceipt = receipt(await first.until("FIRST_SIGNED"));
      assert.equal(firstReceipt.status, "open");
      second.send(`set local role service_role; ${sign(lessees[1])}\n\\echo SECOND_SIGNED`);
      await assertWaiting(secondPid, firstPid, "the agreement envelope");
      assert.equal(summary().signedCount, 1);
      assert.equal(artifacts(id, lessees[0]).evidenceText, null);
      first.send("commit;\n\\echo FIRST_COMMITTED");
      await first.until("FIRST_COMMITTED");
      secondReceipt = receipt(await second.until("SECOND_SIGNED"));
      assert.equal(secondReceipt.status, "executed");
      assert.equal(summary().status, "open");
      assert.equal(summary().signedCount, 2);
      assert.equal(artifacts(id, lessees[0]).evidenceText, null);
      second.send("commit;\n\\echo SECOND_COMMITTED");
      await second.until("SECOND_COMMITTED");
      assert.equal(first.errors + second.errors, "");
    } finally {
      first.close();
      second.close();
    }
    assert.equal(summary().status, "executed");
    assert.equal(summary().signedCount, 3);
    const bundle = artifacts(id, lessees[0]);
    assert.deepEqual(artifacts(id, lessees[1]), bundle);
    assert.equal(bundle.source.versionId, pdf.id);
    assert.equal(bundle.source.sha256, digest);
    assert.equal(createHash("sha256").update(bundle.evidenceText).digest("hex"), bundle.evidenceSha256);
    const record = JSON.parse(bundle.evidenceText);
    assert.equal(record.agreementId, id);
    assert.equal(record.sourceVersionId, pdf.id);
    assert.equal(record.sourceSha256, digest);
    assert.equal(record.intent, intent);
    const signers = [landlord, ...lessees];
    const receipts = [ownerReceipt, firstReceipt, secondReceipt];
    assert.deepEqual(record.signatures.map(({ name, capacity, consentVersion, signedAt }) => ({ name, capacity, consentVersion, signedAt })),
      signers.map(({ name }, index) => ({ name, capacity: index ? "lessee" : "landlord", consentVersion: disclosure, signedAt: receipts[index].signedAt })));

    const trace = () => JSON.parse(sql(`select jsonb_build_object('envelope',to_jsonb(a),
      'signatures',(select jsonb_agg(to_jsonb(s) order by s.user_id) from private.rental_agreement_signatures s where s.agreement_id=a.id),
      'audits',(select jsonb_agg(to_jsonb(e) order by e.id) from audit.audit_events e where e.resource_type='rental_agreement' and e.resource_id=a.id),
      'events',(select jsonb_agg(to_jsonb(e) order by e.id) from private.outbox_events e where e.aggregate_type='rental_agreement' and e.aggregate_id=a.id),
      'jobs',(select jsonb_agg(to_jsonb(j) order by j.id) from private.notification_jobs j where j.organization_id=a.organization_id
        and j.payload->>'agreementId'=a.id::text)) from private.rental_agreements a where a.id=${envelope};`));
    const completed = trace();
    const execAudits = completed.audits.filter(({ action_code }) => action_code === "rental_agreement.executed");
    const execEvents = completed.events.filter(({ event_type }) => event_type === "rental_agreement.executed");
    const signedAudits = completed.audits.filter(({ action_code }) => action_code === "rental_agreement.signed");
    assert.equal(execAudits.length, 1);
    assert.equal(execEvents.length, 1);
    assert.equal(completed.envelope.evidence_sha256, bundle.evidenceSha256);
    assert.equal(completed.envelope.closed_by, lessees[1].id);
    assert.deepEqual(execAudits[0].after_data, { sourceVersionId: pdf.id, evidenceSha256: bundle.evidenceSha256 });
    assert.equal(execEvents[0].payload.evidenceSha256, bundle.evidenceSha256);
    assert.deepEqual(signedAudits.map(({ actor_user_id }) => actor_user_id).sort(), signers.map(({ id }) => id).sort());
    assert.ok(signedAudits.every(({ after_data }) => after_data.sourceVersionId === pdf.id));
    assert.equal(completed.signatures.length, 3);
    assert.equal(completed.events.filter(({ event_type }) => event_type === "rental_agreement.signed").length, 3);
    const expectedJobs = [`${landlord.id}:rental_agreement_operator_executed`, `${lessees[0].id}:rental_agreement_renter_signed`,
      ...lessees.map(({ id }) => `${id}:rental_agreement_renter_executed`)];
    assert.deepEqual(completed.jobs.map(({ recipient_user_id, template_code }) => `${recipient_user_id}:${template_code}`).sort(), expectedJobs.sort());
    assert.ok(completed.jobs.every(({ status }) => status === "queued"));

    for (const [index, signer] of signers.entries()) {
      assert.deepEqual(signAsServer(signer), { ...receipts[index], status: "executed", replayed: true });
    }
    assert.throws(() => sql(`set role service_role; ${sign(lessees[1], "Different synthetic name")}`), /IDEMPOTENCY_CONFLICT/);
    assert.deepEqual(trace(), completed);
    assert.deepEqual(artifacts(id, lessees[0]), bundle);
    assert.equal(deliveries(), deliveryBaseline);
    return { observedEnvelopeLock: true, signatures: 3, executionAudits: 1, executionEvents: 1,
      identicalArtifacts: true, exactReplayWithNoWrites: true, localQueuedNotices: completed.jobs.length, newProviderReceipts: 0 };
  }
  const concurrentVerifiedSignatures = await exerciseSignatures();

  // Both property permissions remain necessary after the owner gate.
  sql(`insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    select organization_id,id,${primary} from public.organization_memberships where organization_id=${org}
      and user_id=${quote(admin.id)} and role_code='org_owner';`);
  assert.deepEqual(read("properties").items.map(({ id }) => id), [primaryProperty]);
  assert.deepEqual(read("units", { propertyId: separateProperty, selected: otherUnitId }), noScope);
  assert.deepEqual(read("documents", { ...pdfScope, selected: unitSource.id }).selected, unitSource);
  sql(`delete from public.role_permissions where role_code='org_owner';
    insert into public.role_permissions(role_code,permission_code) values
      ('org_owner','property.read'),('org_owner','lease.manage'),('org_owner','documents.read');`);
  assert.deepEqual(read("documents", pdfScope), noScope);
  sql(`delete from public.role_permissions where role_code='org_owner' and permission_code='lease.manage';
    insert into public.role_permissions(role_code,permission_code) values ('org_owner','documents.manage');`);
  assert.deepEqual(read("documents", pdfScope), noScope);
  sql(`update auth.users set email_confirmed_at=null where id=${quote(admin.id)};`);
  assert.throws(() => read("properties"), /AGREEMENT_ISSUE_FORBIDDEN/);

  console.log(JSON.stringify({ postgres, baseline, pdfUpgrade: { counts: pdfUpgradeCounts, sha256: pdfUpgradeSha256 },
    migrations: { counts, sha256 }, laterExpandFiles: laterExpands.map(({ file }) => file),
    originalVersionCap: oldVersionIds.length, properties, units, documents,
    unrelatedNewerVersionsHidEligibleV1: true, exactPropertyWideVersionAndNativeReplay: true, ownerVerificationAndMfa: true,
    independentPropertyPermissions: true, bothWorkspacePaths: true, noAccountingBookRequirement: true,
    everyNewerVersionBlocksFreshEarlierPin: true, cleanLatestCanIssue: true, preUpgradeArtifactAndRosterPreserved: true,
    uploadBeforeIssueDenied: true, issueBeforeUploadKeepsPin: true, repeatableReadStaleSourceDenied: true,
    newMailJobsForIssuance: 0, concurrentVerifiedSignatures }));
});
