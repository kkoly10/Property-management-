import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_management_agreement_evidence";
const literal = (value) => value == null ? "null" : quote(value);
const digest = (text) => createHash("sha256").update(text).digest("hex");

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, book, property, separateProperty, admin, predecessor, successor, ownerA, ownerB, resident, owners }
    = prepareMaintenancePostgresFixture(psql, database);
  const owner = quote(owners[0].ownerEntityId);
  const interest = sql(`select id from public.ownership_interests where organization_id=${org} and property_id=${property} and owner_entity_id=${owner};`);
  const rows = (who, call) => JSON.parse(actor(who, `select coalesce(jsonb_agg(to_jsonb(item)),'[]'::jsonb) from public.${call} item;`));
  assert.equal(sql(`select has_table_privilege('authenticated','public.owner_entities','select')
    or has_table_privilege('authenticated','public.ownership_interests','select');`), "f");
  assert.equal(rows(admin, `get_operator_owner_directory(${org})`).length, 2);
  assert.deepEqual(rows(admin, `get_operator_owner_directory(${org},${owner})`).map(({ owner_entity_id }) => owner_entity_id), [owners[0].ownerEntityId]);
  assert.deepEqual(rows(admin, `get_operator_owner_interests(${org},${owner})`).map(({ ownership_interest_id }) => ownership_interest_id), [interest]);
  const recipients = rows(admin, `get_operator_owner_document_recipients(${org})`);
  assert.equal(recipients.length, 2);
  assert.ok(recipients.every((item) =>
    Object.keys(item).sort().join(",")==="display_name,has_email,id" && item.has_email));
  assert.deepEqual(rows(predecessor, `get_operator_owner_directory(${org})`), []);
  assert.throws(() => rows(ownerA, `get_operator_owner_interests(${org},${owner})`), /ORGANIZATION_SCOPE_DENIED/);
  const [today, nextDay, yesterday] = sql("select d,d+1,d-1 from (select (now() at time zone 'America/New_York')::date d) x;").split("|");
  const fullScope = `${org},${property},${owner},${book}`;
  const ledgerState = () => sql(`select
    (select count(*) from public.journal_transactions where organization_id=${org}) || '|' ||
    (select count(*) from public.journal_entries where organization_id=${org}) || '|' ||
    (select count(*) from public.payments where organization_id=${org}) || '|' ||
    (select count(*) from reporting.owner_statement_snapshots where organization_id=${org}) || '|' ||
    (select count(*) from private.notification_jobs where organization_id=${org});`);
  function upload(title, site = property, clean = true, hashKey = title) {
    const sha = digest(hashKey);
    const grant = command(admin, `create_document_upload_grant(${org},'property',${site},'management_agreement',${quote(title)},
      'fixture-management-agreement.pdf','application/pdf',128,${quote(randomUUID())})`);
    const file = JSON.parse(sql(`set role service_role; select public.finalize_document(${quote(admin.id)},${quote(grant.grantId)},
      ${quote(sha)},${quote(randomUUID())});`));
    if (clean) sql(`update public.document_versions set upload_status='clean' where id=${quote(file.versionId)};`);
    return { ...file, sha };
  }
  const tiedTitle = "Shared signed management agreement";
  const tied = Array.from({ length: 32 }, (_, index) => upload(tiedTitle, property, true, `${tiedTitle} ${index}`))
    .sort((left, right) => left.versionId.localeCompare(right.versionId));
  const first = tied.at(-1);
  const second = upload("Replacement signed by the same property parties");
  const pending = upload("Quarantine control", property, false);
  const wrongProperty = upload("Wrong property control", quote(separateProperty));
  const superseded = upload("Stale exact file control");
  sql(`insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
    sha256_hex,original_filename,uploaded_by,upload_status,supersedes_version_id)
    values(${org},${quote(superseded.documentId)},2,'private-documents','fixtures/newer-management-evidence.pdf','application/pdf',128,
      ${quote(digest("newer"))},'newer.pdf',${quote(admin.id)},'quarantined',${quote(superseded.versionId)});`);
  const statement = () => command(admin, `get_owner_statement_draft(${org},${book},${owner},${property},${quote(today)},${quote(today)})`);
  const financialBaseline = ledgerState();
  const statementBaseline = statement();

  const recordId = randomUUID();
  const operation = randomUUID();
  function record({ who = admin, level = "aal2", id = recordId, key = operation, revision = 0, action = "recorded", file = first,
    scope = fullScope, interestId = interest, hash = file?.sha, signed = today, starts = today, ends = null,
    review = "management_agreement_evidence@1", confirmed = true, reason = null } = {}) {
    return command(who, `record_management_agreement_evidence(${scope},${quote(id)},${revision},${quote(key)},${quote(action)},
      ${literal(interestId)},${literal(file?.versionId)},${literal(hash)},${literal(signed)},${literal(starts)},${literal(ends)},
      ${literal(review)},${confirmed},${literal(reason)})`, level);
  }
  const read = (who = admin, level = "aal2", selectedOwner = owner, before = null) => command(who,
    `get_management_agreement_evidence(${org},${property},${selectedOwner},${literal(before)},'')`, level);
  const optionsRequest = ({ query = "", after = null, selected = null, limit = 25, site = property, selectedOwner = owner,
    currentBook = book, workspace = org } = {}) => `get_management_agreement_evidence_options_page(
      ${workspace},${site},${selectedOwner},${currentBook},${quote(query)},${literal(after)},${literal(selected)},${limit})`;
  const options = (input, who = admin, level = "aal2") => command(who, optionsRequest(input), level);

  const formerlyCapped = command(admin,
    `get_management_agreement_evidence(${org},${property},${owner},null,${quote(tiedTitle)})`).documents;
  assert.deepEqual(formerlyCapped.map(({ id }) => id), tied.slice(0, 30).map(({ versionId }) => versionId));
  assert.ok(!formerlyCapped.some(({ id }) => id === first.versionId));
  const filenameMatches = command(admin,
    `get_management_agreement_evidence(${org},${property},${owner},null,'fixture-management-agreement.pdf')`).documents;
  assert.equal(filenameMatches.length, 30);
  assert.ok(!filenameMatches.some(({ id }) => id === first.versionId));
  const firstPage = options({ query: `  ${tiedTitle.toUpperCase()} ` });
  assert.equal(firstPage.total, 32);
  assert.equal(firstPage.invalidCursor, false);
  assert.deepEqual(firstPage.items.map(({ id }) => id), tied.slice(0, 25).map(({ versionId }) => versionId));
  assert.equal(firstPage.nextId, firstPage.items.at(-1).id);
  const secondPage = options({ query: tiedTitle, after: firstPage.nextId });
  assert.equal(secondPage.total, 32);
  assert.deepEqual(secondPage.items.map(({ id }) => id), tied.slice(25).map(({ versionId }) => versionId));
  assert.equal(secondPage.nextId, null);
  const recovered = options({ query: "no such filename", selected: first.versionId });
  const exactChoice = { id: first.versionId, documentId: first.documentId, title: tiedTitle,
    filename: "fixture-management-agreement.pdf", sha256: first.sha };
  assert.deepEqual(recovered, { items: [], total: 0, nextId: null, selected: exactChoice, invalidCursor: false });
  assert.equal(options({ query: "FIXTURE-management-agreement.pdf" }).total, 33);
  assert.deepEqual(options({ selectedOwner: quote(owners[1].ownerEntityId), selected: first.versionId }).selected, exactChoice);
  assert.equal(actor(admin, `begin read only; select public.${optionsRequest({ selected: first.versionId })}
    ->'selected'->>'id'; commit;`, "aal2"), first.versionId);

  const staleAnchor = tied[24];
  sql(`insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
    sha256_hex,original_filename,uploaded_by,upload_status,supersedes_version_id)
    values(${org},${quote(staleAnchor.documentId)},2,'private-documents','fixtures/quarantined-replacement-agreement.pdf',
      'application/pdf',128,${quote(digest("new quarantined anchor"))},'quarantined-newer.pdf',${quote(admin.id)},'quarantined',
      ${quote(staleAnchor.versionId)});`);
  assert.deepEqual(options({ query: tiedTitle, after: staleAnchor.versionId, selected: staleAnchor.versionId }),
    { items: [], total: 31, nextId: null, selected: null, invalidCursor: true });
  assert.deepEqual(options({ query: "Replacement", after: first.versionId, selected: first.versionId }),
    { items: [], total: 1, nextId: null, selected: exactChoice, invalidCursor: true });
  for (const { versionId } of [wrongProperty, pending, superseded]) {
    assert.deepEqual(options({ query: tiedTitle, after: versionId, selected: versionId }),
      { items: [], total: 31, nextId: null, selected: null, invalidCursor: true });
  }
  assert.throws(() => options({ selectedOwner: quote(randomUUID()) }), /MANAGEMENT_AGREEMENT_OPTIONS_UNAVAILABLE/);
  assert.throws(() => options({ site: quote(separateProperty) }), /MANAGEMENT_AGREEMENT_OPTIONS_UNAVAILABLE/);
  assert.throws(() => options({ currentBook: quote(randomUUID()) }), /MANAGEMENT_AGREEMENT_OPTIONS_UNAVAILABLE/);
  assert.throws(() => options({}, admin, "aal1"), /MFA_REQUIRED/);
  assert.throws(() => options({}, predecessor), /MANAGEMENT_AGREEMENT_SCOPE_DENIED/);
  assert.throws(() => options({}, successor), /MANAGEMENT_AGREEMENT_SCOPE_DENIED/);
  assert.throws(() => options({}, ownerA), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => options({ workspace: quote(randomUUID()) }), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => options({ limit: 51 }), /INVALID_MANAGEMENT_AGREEMENT_QUERY/);
  assert.throws(() => options({ query: "a".repeat(101) }), /INVALID_MANAGEMENT_AGREEMENT_QUERY/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.${optionsRequest()};`), /permission denied/);
  }
  sql(`update public.accounting_books set status='restricted' where id=${book};`);
  assert.throws(() => options({ selected: first.versionId }), /MANAGEMENT_AGREEMENT_OPTIONS_UNAVAILABLE/);
  sql(`update public.accounting_books set status='open' where id=${book};`);
  sql(`update public.organization_subscriptions set plan_code='starter' where organization_id=${org};`);
  assert.throws(() => options({ selected: first.versionId }), /OWNER_PLAN_UNAVAILABLE/);
  sql(`update public.organization_subscriptions set plan_code='pro' where organization_id=${org};`);

  assert.throws(() => record({ level: "aal1" }), /MFA_REQUIRED/);
  for (const who of [ownerA, ownerB, resident, predecessor, successor]) {
    assert.throws(() => record({ who }), /SCOPE_DENIED/);
  }
  for (const who of [ownerA, ownerB, resident]) {
    assert.throws(() => read(who), /ORGANIZATION_SCOPE_DENIED/);
  }
  assert.equal(read(successor), null);
  assert.throws(() => record({ file: wrongProperty }), /MANAGEMENT_AGREEMENT_PDF_UNAVAILABLE/);
  assert.throws(() => record({ file: pending }), /MANAGEMENT_AGREEMENT_PDF_UNAVAILABLE/);
  assert.throws(() => record({ file: superseded }), /MANAGEMENT_AGREEMENT_PDF_UNAVAILABLE/);
  assert.throws(() => record({ file: staleAnchor }), /MANAGEMENT_AGREEMENT_PDF_UNAVAILABLE/);
  assert.throws(() => record({ hash: digest("wrong hash") }), /MANAGEMENT_AGREEMENT_PDF_UNAVAILABLE/);
  assert.throws(() => record({ review: "stale_review@0" }), /INVALID_MANAGEMENT_AGREEMENT_EVIDENCE/);
  assert.throws(() => record({ confirmed: false }), /INVALID_MANAGEMENT_AGREEMENT_EVIDENCE/);
  assert.throws(() => record({ signed: nextDay }), /MANAGEMENT_AGREEMENT_DATES_UNAVAILABLE/);
  assert.throws(() => record({ ends: yesterday }), /INVALID_MANAGEMENT_AGREEMENT_EVIDENCE/);
  assert.throws(() => record({ scope: `${org},${property},${quote(owners[1].ownerEntityId)},${book}` }), /MANAGEMENT_AGREEMENT_DATES_UNAVAILABLE/);
  assert.throws(() => record({ scope: `${org},${property},${owner},${quote(randomUUID())}` }), /MANAGEMENT_AGREEMENT_CONTEXT_CHANGED/);

  const created = record({ file: { versionId: recovered.selected.id, sha: recovered.selected.sha256 } });
  assert.deepEqual(record(), created);
  assert.throws(() => record({ file: second }), /MANAGEMENT_AGREEMENT_RETRY_CONFLICT/);
  assert.equal(read().records[0].sha256, first.sha);
  assert.equal(read().records[0].documentVersionId, first.versionId);
  assert.equal(read(predecessor).records[0].documentVersionId, first.versionId);
  assert.equal(read(predecessor).canManage, false);
  assert.throws(() => sql(`update public.document_versions set sha256_hex=${quote(digest("different bytes"))}
    where id=${quote(first.versionId)};`), /MANAGEMENT_AGREEMENT_FILE_IDENTITY_IMMUTABLE/);
  assert.equal(read(admin, "aal2", quote(owners[1].ownerEntityId)).records.length, 0);
  const replace = { revision: 1, action: "replaced", key: randomUUID(), file: second, reason: "Later executed copy supplied" };
  const replaced = record(replace);
  assert.deepEqual(record(replace), replaced);
  assert.throws(() => record({ ...replace, key: randomUUID() }), /MANAGEMENT_AGREEMENT_REVISION_CONFLICT/);
  const changed = read().records;
  assert.deepEqual(changed.map(({ revision, current, documentVersionId }) => [revision,current,documentVersionId]),
    [[2,true,second.versionId],[1,false,first.versionId]]);
  assert.deepEqual(read(admin,"aal2",owner,replaced.id).records.map(({ id }) => id), [created.id]);

  const withdraw = { revision: 2, action: "withdrawn", key: randomUUID(), interestId: null, file: null, signed: null,
    starts: null, review: null, confirmed: false, reason: "Recorded evidence withdrawn by operator" };
  const withdrawn = record(withdraw);
  assert.deepEqual(record(withdraw), withdrawn);
  assert.throws(() => record({ ...replace, revision: 3, key: randomUUID() }), /MANAGEMENT_AGREEMENT_REVISION_CONFLICT/);
  assert.equal(read().records[0].documentVersionId, second.versionId);
  assert.throws(() => sql(`delete from private.management_agreement_evidence where id=${quote(created.id)};`), /MANAGEMENT_AGREEMENT_EVIDENCE_IMMUTABLE/);
  assert.equal(ledgerState(), financialBaseline);
  assert.deepEqual(statement(), statementBaseline);

  sql(`update public.organizations set status='closing' where id=${org};`);
  assert.equal(read().canManage, false);
  assert.equal(read().records.length, 3);
  assert.throws(() => options({ selected: first.versionId }), /MANAGEMENT_AGREEMENT_WORKSPACE_READ_ONLY/);
  assert.deepEqual(record(), created);
  assert.throws(() => record({ id: randomUUID(), key: randomUUID() }), /MANAGEMENT_AGREEMENT_WORKSPACE_READ_ONLY/);
  assert.throws(() => command(admin, `prepare_portfolio_export(${org},true)`, "aal1"), /MFA_REQUIRED/);
  assert.throws(() => command(ownerA, `prepare_portfolio_export(${org},true)`), /ORGANIZATION_SCOPE_DENIED|WORKSPACE_OWNER_REQUIRED/);
  const exported = command(admin, `prepare_portfolio_export(${org},true)`);
  const datasets = JSON.parse(exported.snapshotText).datasets;
  assert.deepEqual(datasets.management_agreement_evidence.map(({ id }) => id).sort(), [created.id,replaced.id,withdrawn.id].sort());
  assert.doesNotMatch(JSON.stringify(datasets.management_agreement_evidence), /reason|request_hash|reviewed_by|storage_path/);
  assert.ok(exported.files.some((file) => file.versionId===first.versionId && file.sha256===first.sha));
  assert.ok(exported.files.some((file) => file.versionId===second.versionId && file.sha256===second.sha));
  assert.ok(!exported.files.some((file) => file.versionId===pending.versionId));
  assert.equal(sql(`select count(*) from audit.audit_events where organization_id=${org} and action_code like 'management_agreement.evidence_%';`), "3");
  const events = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('type',event_type,'aggregate',aggregate_type,
    'id',aggregate_id,'correlation',correlation_id,'payload',payload) order by (payload->>'revision')::integer)
    from private.outbox_events where organization_id=${org} and event_type like 'management_agreement.evidence_%';`));
  assert.deepEqual(events, [[created, operation],[replaced, replace.key],[withdrawn, withdraw.key]].map(([entry, correlation]) => ({
    type: `management_agreement.evidence_${entry.action}`, aggregate: "management_agreement", id: recordId, correlation,
    payload: { recordId, revision: entry.revision, action: entry.action },
  })));
  assert.equal(ledgerState(), financialBaseline);

  console.log(JSON.stringify({ postgres, migrations, immutableReviewedRevisions: 3, pinnedCleanSignedVersions: 2,
    staleRepeatAndWrongScopeRejected: true, protectedOwnerProjectionScope: true, blockedQuarantineAndStaleUpload: true, mfaRequired: true,
    closingReadAndExactReplayRetained: true, portfolioExportIncludesSanitizedEvidence: true, scopedOutboxEvents: events.length,
    sourceOptions: { legacyCap: formerlyCapped.length, tiedVersions: tied.length, pageSizes: [firstPage.items.length, secondPage.items.length],
      exactRecoveredAndRecorded: true, readOnlyProjection: true, latestQuarantinedAnchorInvalid: true },
    financialAndNotificationDeltas: 0,
    excluded: ["physical document bytes and external signature verification", "fee approval and calculated accounting consequences"] }));
});
