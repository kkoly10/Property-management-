import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_owner_remittance_series";
const nullableId = (id) => id === null ? "null" : quote(id);
const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, command, actor, admin, predecessor, successor, owners, org, book, property, separateProperty, episode, today } =
    prepareMaintenancePostgresFixture(psql, database);
  const [{ ownerEntityId }, sibling] = owners;
  const owner = quote(ownerEntityId);
  const [first, correctedDay, middleDay] = sql("select current_date-12,current_date-11,current_date-8;").split("|");
  const schedule = quote(episode.chargeScheduleId);
  // Give the isolated schedule three historical due dates. The posting and statement commands still build the journals.
  sql(`update public.charge_schedules set starts_on=${quote(first)} where organization_id=${org} and id=${schedule};`);
  function postDue(day) {
    sql(`update public.charge_schedules set next_run_on=${quote(day)} where organization_id=${org} and id=${schedule};`);
    const result = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(${quote(day)},array[${schedule}]::uuid[],${key()});`));
    assert.equal(result.generatedCount, 1);
  }
  const statementArgs = (start, end, entity = owner, ledger = book) => [org, ledger, entity, property, quote(start), quote(end)].join(",");
  const draftFor = (args, user = admin) => command(user, `get_owner_statement_draft(${args})`);
  function finalize(start, end, entity = owner, reason = "null") {
    const args = statementArgs(start, end, entity);
    const draft = draftFor(args);
    return command(admin, `finalize_owner_statement(${args},${quote(draft.sha256Hex)},${key()},${reason})`);
  }
  const evidence = key();
  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
    values(${evidence},${org},${property},'owner_remittance_evidence','Synthetic external owner receipt',${quote(admin.id)});
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
      sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${evidence},1,'private-documents',
      'fixture/owner-receipt.pdf','application/pdf',128,${quote("a".repeat(64))},'owner-receipt.pdf',${quote(admin.id)},'clean');`);
  const remittance = (id, amount, reference) => `record_owner_remittance(${org},${owner},${property},${quote(id)},${amount},
    'USD',${quote(today)},${quote(reference)},${evidence},${key()})`;

  postDue(first);
  const olderPeriod = statementArgs(first, correctedDay);
  const initialDraft = draftFor(olderPeriod);
  assert.equal(initialDraft.finalizedVersion, null);
  const v1 = finalize(first, correctedDay);
  assert.equal(v1.netOwnerPositionMinor, 55000);
  assert.equal(v1.sha256Hex, initialDraft.sha256Hex);
  const newest = finalize(today, today);
  assert.equal(newest.netOwnerPositionMinor, 0);
  const statementRow = (snapshotId) => sql(`select to_jsonb(s) from reporting.owner_statement_snapshots s
    where s.organization_id=${org} and s.id=${quote(snapshotId)};`);
  const originals = [v1, newest].map(({ statementSnapshotId }) => statementRow(statementSnapshotId));
  const finalizedVersion = (statement, matchesCalculation) => ({ statementSnapshotId: statement.statementSnapshotId,
    versionNumber: statement.versionNumber, matchesCalculation });
  assert.deepEqual(draftFor(olderPeriod).finalizedVersion, finalizedVersion(v1, true));
  assert.deepEqual(draftFor(statementArgs(today, today)).finalizedVersion, finalizedVersion(newest, true));
  const priorReceipt = command(admin, remittance(v1.statementSnapshotId, 10000, "SYNTHETIC-EARLIER-RECEIPT"));
  postDue(correctedDay);
  const olderDraft = draftFor(olderPeriod);
  assert.notEqual(olderDraft.sha256Hex, v1.sha256Hex);
  assert.deepEqual(olderDraft.finalizedVersion, finalizedVersion(v1, false));
  assert.equal(draftFor(statementArgs(first, correctedDay, quote(sibling.ownerEntityId))).finalizedVersion, null);
  assert.throws(() => draftFor(olderPeriod, successor), /OWNER_STATEMENT_SCOPE_DENIED/);
  assert.throws(() => command(admin, `finalize_owner_statement(${olderPeriod},${quote(olderDraft.sha256Hex)},${key()})`),
    /OWNER_STATEMENT_CORRECTION_REASON_REQUIRED/);
  const v2 = finalize(first, correctedDay, owner, quote("Include the second posted rent charge"));
  assert.equal(v2.versionNumber, 2);
  assert.equal(v2.statementSeriesId, v1.statementSeriesId);
  assert.equal(v2.sha256Hex, olderDraft.sha256Hex);
  assert.equal(v2.netOwnerPositionMinor, 110000);
  assert.equal(JSON.parse(statementRow(v2.statementSnapshotId)).supersedes_snapshot_id, v1.statementSnapshotId);
  assert.deepEqual([v1, newest].map(({ statementSnapshotId }) => statementRow(statementSnapshotId)), originals);
  assert.deepEqual(draftFor(olderPeriod).finalizedVersion, finalizedVersion(v2, true));
  const correctionEntries = JSON.parse(sql(`select jsonb_object_agg(code,signed) from (
    select a.account_code as code, sum(e.debit_minor-e.credit_minor) as signed
    from public.journal_transactions j join public.journal_entries e on e.journal_transaction_id=j.id and e.organization_id=j.organization_id
    join public.ledger_accounts a on a.accounting_book_id=e.accounting_book_id and a.organization_id=e.organization_id and a.id=e.ledger_account_id
    where j.organization_id=${org} and j.source_id=${quote(v2.statementSnapshotId)} and j.source_type='owner_statement_snapshot'
      and j.transaction_type='owner_statement_accrual_correction' and e.owner_entity_id=${owner}
      and e.accounting_book_id=${book} and e.property_id=${property} group by a.account_code
  ) entries;`));
  assert.deepEqual(correctionEntries, { 2100: -55000, 3905: 55000 });
  postDue(middleDay);
  const middle = finalize(middleDay, middleDay);
  assert.equal(middle.netOwnerPositionMinor, 55000);
  const siblingStatement = finalize(first, correctedDay, quote(sibling.ownerEntityId));
  const otherBook = command(admin, `create_operating_entity_and_book(${org},'Statement fixture separate book','Separate','US',
    'company','USD','Separate statement book',${key()})`).accountingBookId;
  assert.throws(() => draftFor(statementArgs(first, correctedDay, owner, quote(otherBook))), /OWNER_STATEMENT_CONTEXT_NOT_FOUND/);
  const otherWorkspace = quote(JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(${quote(admin.id)},
    'Second statement fixture','second-statement-fixture','property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()});`)).organizationId);

  const listing = ({ selected = null, after = null, limit = 1, site = property, selectedBook = book, entity = owner } = {}) =>
    `get_operator_owner_remittance_statement_series(${org},${entity},${site},${selectedBook},${nullableId(selected)},${nullableId(after)},${limit})`;
  const list = (options, user = admin) => command(user, listing(options));
  const empty = { items: [], nextId: null, selected: null };
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${otherWorkspace}; select public.${listing()};`), /ORGANIZATION_SCOPE_DENIED/);
  assert.deepEqual(list({ selected: v2.statementSnapshotId }, predecessor), empty);
  assert.deepEqual(list({ selected: v2.statementSnapshotId }, successor), empty);
  assert.deepEqual(list({ site: quote(separateProperty), selected: v2.statementSnapshotId }), empty);
  assert.deepEqual(list({ selectedBook: quote(otherBook), selected: v2.statementSnapshotId }), empty);
  assert.equal(list({ selected: siblingStatement.statementSnapshotId }).selected, null);
  assert.throws(() => list({ after: siblingStatement.statementSnapshotId }), /INVALID_OWNER_REMITTANCE_SERIES_CURSOR/);
  assert.equal(list({ selected: v1.statementSnapshotId }).selected, null);

  sql(`update public.organization_subscriptions set status='restricted' where organization_id=${org} and plan_code='pro';`);
  const context = command(admin, `get_operator_owner_statement_workspace(${org})`).owners.find((row) => row.ownerEntityId === ownerEntityId);
  assert.equal(context.settlementOnly, true);
  assert.equal(context.latestStatement.statementSnapshotId, newest.statementSnapshotId);
  assert.equal(context.latestStatement.availableToRemitMinor, 0);
  assert.equal(context.ownerPayableMinor, 155000);

  const historyCall = ({ after = null, site = property, selectedBook = book } = {}) => `get_operator_finalized_owner_statement_page(
    ${org},${owner},${site},${selectedBook},${nullableId(after)},2)`;
  const history = (options, user = admin) => command(user, historyCall(options), "aal1");
  const financialState = () => sql(`select jsonb_build_object(
    'statements',(select count(*) from reporting.owner_statement_snapshots where organization_id=${org}),
    'transactions',(select count(*) from public.journal_transactions where organization_id=${org}),
    'remittances',(select count(*) from public.owner_remittance_records where organization_id=${org}),
    'audit',(select count(*) from audit.audit_events where organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org}));`);
  const beforeHistory = financialState();
  const newerSnapshots = history();
  assert.equal(newerSnapshots.nextId, middle.statementSnapshotId);
  assert.deepEqual(newerSnapshots.items.map(({ statementSnapshotId }) => statementSnapshotId), [newest.statementSnapshotId, middle.statementSnapshotId]);
  assert.equal(newerSnapshots.items[0].netOwnerPositionMinor, 0);
  const legacySnapshots = history({ after: newerSnapshots.nextId });
  assert.equal(legacySnapshots.nextId, null);
  assert.deepEqual(legacySnapshots.items.map(({ statementSnapshotId, versionNumber, superseded }) => [statementSnapshotId, versionNumber, superseded]), [
    [v2.statementSnapshotId, 2, false], [v1.statementSnapshotId, 1, true],
  ]);
  for (const snapshot of [v1, newest]) {
    const detail = command(admin, `get_owner_statement_detail(${quote(snapshot.statementSnapshotId)})`, "aal1");
    assert.equal(detail.statementSnapshotId, snapshot.statementSnapshotId);
    assert.equal(detail.sha256Hex, snapshot.sha256Hex);
    assert.equal(detail.snapshot.netOwnerPositionMinor, snapshot.netOwnerPositionMinor);
  }
  assert.equal(history(undefined, predecessor), null);
  assert.equal(history(undefined, successor), null);
  assert.equal(history({ site: quote(separateProperty) }), null);
  assert.equal(history({ selectedBook: quote(otherBook) }), null);
  assert.throws(() => history({ after: siblingStatement.statementSnapshotId }), /INVALID_FINALIZED_OWNER_STATEMENT_CURSOR/);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${otherWorkspace}; select public.${historyCall()};`), /ORGANIZATION_SCOPE_DENIED/);

  // The existing exact download and the list share the non-suspended historical fallback.
  const orgStatus = sql(`select status from public.organizations where id=${org};`);
  sql(`update public.organization_subscriptions set plan_code='free' where organization_id=${org};`);
  assert.deepEqual(history({ after: middle.statementSnapshotId }), legacySnapshots);
  assert.equal(command(admin, `get_owner_statement_detail(${quote(v1.statementSnapshotId)})`, "aal1").sha256Hex, v1.sha256Hex);
  sql(`update public.organizations set status='suspended' where id=${org};`);
  assert.equal(history(), null);
  assert.throws(() => command(admin, `get_owner_statement_detail(${quote(v1.statementSnapshotId)})`, "aal1"), /OWNER_STATEMENT_NOT_FOUND/);
  sql(`update public.organizations set status=${quote(orgStatus)} where id=${org};
    update public.organization_subscriptions set plan_code='pro' where organization_id=${org};`);
  assert.equal(financialState(), beforeHistory);

  const firstPage = list({ selected: v2.statementSnapshotId });
  assert.deepEqual(firstPage.items.map((row) => row.statementSnapshotId), [middle.statementSnapshotId]);
  assert.equal(firstPage.nextId, middle.statementSnapshotId);
  assert.equal(firstPage.selected.statementSnapshotId, v2.statementSnapshotId);
  assert.equal(firstPage.selected.remittedMinor, 10000);
  assert.equal(firstPage.selected.availableToRemitMinor, 100000);
  const secondPage = list({ after: firstPage.nextId });
  assert.deepEqual(secondPage.items, [firstPage.selected]);
  assert.equal(secondPage.nextId, null);

  const snapshots = () => sql(`select jsonb_agg(to_jsonb(s) order by id) from reporting.owner_statement_snapshots s where organization_id=${org};`);
  const saved = snapshots();
  const post = remittance(v2.statementSnapshotId, 100000, "SYNTHETIC-COMPLETE-OLDER-PERIOD");
  assert.throws(() => command(admin, post, "aal1"), /OWNER_REMITTANCE_MFA_REQUIRED/);
  assert.throws(() => command(admin, remittance(v1.statementSnapshotId, 1, "SYNTHETIC-SUPERSEDED")), /OWNER_STATEMENT_VERSION_SUPERSEDED/);
  const receipt = command(admin, post);
  assert.deepEqual(command(admin, post), receipt);
  assert.equal(receipt.availableOwnerPayableMinor, 55000);
  assert.equal(snapshots(), saved);
  assert.deepEqual(list({ after: firstPage.nextId, selected: v2.statementSnapshotId }), {
    items: [], nextId: null, selected: { ...firstPage.selected, remittedMinor: 110000, availableToRemitMinor: 0 },
  });
  assert.equal(command(admin, `get_owner_statement_detail(${quote(v2.statementSnapshotId)})`).remittances.length, 2);
  assert.deepEqual(history(), newerSnapshots);
  assert.deepEqual(history({ after: middle.statementSnapshotId }), legacySnapshots);
  const entries = JSON.parse(sql(`select jsonb_agg(jsonb_build_array(a.account_code,e.debit_minor,e.credit_minor,
    e.accounting_book_id,e.property_id,e.owner_entity_id) order by a.account_code) from public.journal_entries e
    join public.ledger_accounts a on a.organization_id=e.organization_id and a.accounting_book_id=e.accounting_book_id and a.id=e.ledger_account_id
    where e.organization_id=${org} and e.journal_transaction_id=${quote(receipt.journalTransactionId)};`));
  const dimension = [book.slice(1, -1), property.slice(1, -1), ownerEntityId];
  assert.deepEqual(entries, [["1040", 0, 100000, ...dimension], ["2100", 100000, 0, ...dimension]]);
  assert.equal(sql(`select count(*) from public.owner_remittance_records where organization_id=${org}
    and id in (${quote(priorReceipt.remittanceId)},${quote(receipt.remittanceId)});`), "2");
  assert.equal(sql(`select count(*) from public.payment_attempts where organization_id=${org};`), "0");

  if (process.argv.includes("--preparation-page")) {
    const pageSize = 25;
    const prepCall = (after = null, limit = pageSize, workspace = org) => `get_operator_owner_statement_preparation_page(
      ${workspace},${nullableId(after?.propertyId ?? null)},${nullableId(after?.ownerEntityId ?? null)},${limit})`;
    const page = (who = admin, after = null, limit = pageSize, workspace = org) => command(who, prepCall(after, limit, workspace), "aal1");
    const direct = (entity, site) => command(admin, `get_operator_owner_statement_context(${org},${quote(entity)},${quote(site)})`, "aal1");
    const compact = (row) => ({ propertyId: row.propertyId, ownerEntityId: row.ownerEntityId });
    const [firstProperty, lastProperty, sharedOwner, invitedUser, scopedUser, scopedMembership] = Array.from({ length: 6 }, () => randomUUID());
    const invitedEmail = 'preparation-fixture-owner@example.invalid';
    sql(`update public.organization_subscriptions set status='active' where organization_id=${org} and plan_code='pro';
      insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,
        name,property_type,country_code,locality,address_line1,time_zone,status)
      select f.id,p.organization_id,p.operating_entity_id,p.accounting_book_id,p.country_profile_id,
        f.name,p.property_type,p.country_code,p.locality,f.name,p.time_zone,'active'
      from public.properties p cross join (values (${quote(firstProperty)}::uuid,'AAA Scope fixture'),
        (${quote(lastProperty)}::uuid,'ZZZ Scope fixture')) f(id,name) where p.organization_id=${org} and p.id=${property};
      with seeded as (
        insert into public.owner_entities(organization_id,display_name,entity_type)
        select ${org},'Tied Owner','person' from generate_series(1,52) returning id
      )
      insert into public.ownership_interests(organization_id,property_id,owner_entity_id,ownership_fraction,effective_from)
      select ${org},${quote(separateProperty)},id,0.001,current_date from seeded;
      insert into public.owner_entities(id,organization_id,display_name,entity_type,email)
      values(${quote(sharedOwner)},${org},'Shared owner','person',${quote(invitedEmail)});
      insert into public.ownership_interests(organization_id,property_id,owner_entity_id,ownership_fraction,effective_from)
      values (${org},${quote(firstProperty)},${quote(sharedOwner)},0.1,current_date),
        (${org},${quote(lastProperty)},${quote(sharedOwner)},0.1,current_date);
      insert into auth.users(id,email,email_confirmed_at) values (${quote(invitedUser)},${quote(invitedEmail)},now()),
        (${quote(scopedUser)},'statement-preparation-scoped@example.invalid',now());
      insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values (${quote(scopedMembership)},${org},${quote(scopedUser)},'accountant','active');
      insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values (${org},${quote(scopedMembership)},${quote(firstProperty)});`);
    const invitation = command(admin, `invite_relationship_user(${org},${quote(invitedUser)},'owner_entity',${quote(sharedOwner)},
      ${quote(invitedEmail)},'en-US','crecy_owner',${quote('f'.repeat(64))},'ffffffffff',${key()})`);
    assert.equal(invitation.status, "invited");
    command(admin, `record_owner_remittance(${org},${quote(sibling.ownerEntityId)},${property},${quote(siblingStatement.statementSnapshotId)},
      100,'USD',${quote(today)},'SYNTHETIC-PREPARATION-SIBLING',${evidence},${key()})`);

    const beforePreparation = financialState();
    const exactSnapshots = snapshots();
    const canonical = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('propertyId',p.id,'ownerEntityId',oe.id)
      order by p.name,oe.display_name,p.id,oe.id) from public.ownership_interests oi
      join public.properties p on p.organization_id=oi.organization_id and p.id=oi.property_id
      join public.owner_entities oe on oe.organization_id=oi.organization_id and oe.id=oi.owner_entity_id
      where oi.organization_id=${org};`));
    const pages = [page()];
    while (pages.at(-1).next) {
      assert.ok(pages.length < 3);
      pages.push(page(admin, pages.at(-1).next));
    }
    const pageSizes = pages.map(({ items }) => items.length);
    assert.deepEqual(pageSizes, [25,25,6]);
    assert.equal(pages.every(({ total, invalidCursor }) => total === 56 && !invalidCursor), true);
    const cards = pages.flatMap(({ items }) => items);
    assert.deepEqual(cards.map(compact), canonical);
    assert.equal(cards.every((card) => !('evidenceDocuments' in card) && !('remittances' in card)), true);
    const firstCard = pages[0].items.find((card) => card.ownerEntityId === sharedOwner);
    const lastCard = pages[2].items.find((card) => card.ownerEntityId === sharedOwner);
    assert.deepEqual(compact(firstCard), { ownerEntityId: sharedOwner, propertyId: firstProperty });
    assert.deepEqual(compact(lastCard), { ownerEntityId: sharedOwner, propertyId: lastProperty });
    assert.equal(firstCard.inviteHere, true);
    assert.equal(firstCard.invitationState, "invited");
    assert.equal(firstCard.invitationDelivery, "queued");
    assert.equal(firstCard.email, invitedEmail);
    assert.equal(lastCard.inviteHere, false);
    assert.equal(lastCard.invitationDelivery, null);
    assert.equal(lastCard.email, null);
    const scoped = page({ id: scopedUser });
    assert.equal(scoped.total, 1);
    assert.deepEqual(scoped.items.map(compact), [compact(firstCard)]);
    assert.equal(scoped.items[0].invitationState, "invited");
    assert.equal(scoped.items[0].invitationDelivery, "unknown");
    assert.equal(page(predecessor).total, 0);
    assert.equal(page(successor).total, 0);
    for (const entity of [ownerEntityId,sibling.ownerEntityId]) {
      const current = cards.find((card) => card.ownerEntityId === entity);
      const exact = direct(entity, current.propertyId);
      for (const field of ["propertyId","accountingBookId","currencyCode","ownerPayableMinor","latestStatement"]) {
        assert.deepEqual(current[field], exact[field], field);
      }
    }
    const siblingCard = cards.find((card) => card.ownerEntityId === sibling.ownerEntityId);
    assert.equal(siblingCard.latestStatement.remittedMinor, 100);

    const wrongPair = { propertyId: firstProperty, ownerEntityId };
    assert.equal(page(admin, wrongPair).invalidCursor, true);
    assert.equal(page(admin, compact(firstCard), 25, otherWorkspace).invalidCursor, true);
    assert.equal(page({ id: scopedUser }, compact(lastCard)).invalidCursor, true);
    assert.throws(() => command(admin, `get_operator_owner_statement_preparation_page(${org},${quote(firstProperty)},null,25)`),
      /INVALID_OWNER_STATEMENT_PREPARATION_PAGE/);
    assert.throws(() => actor(admin, `set crecy.active_organization_id=${otherWorkspace}; select public.${prepCall()};`), /ORGANIZATION_SCOPE_DENIED/);
    assert.throws(() => page({ id: invitedUser }), /ORGANIZATION_SCOPE_DENIED/);
    const signature = "'public.get_operator_owner_statement_preparation_page(uuid,uuid,uuid,integer)'";
    assert.equal(sql(`select has_function_privilege('authenticated',${signature},'execute')
      and not has_function_privilege('anon',${signature},'execute') and not has_function_privilege('service_role',${signature},'execute');`), "t");

    const removed = pages[0].next;
    sql(`update public.owner_entities set status='archived' where organization_id=${org} and id=${quote(removed.ownerEntityId)};`);
    assert.deepEqual(page(admin, removed), { total: 55, items: [], next: null, invalidCursor: true });
    sql(`update public.organization_subscriptions set status='restricted',plan_code='free' where organization_id=${org};`);
    const settlement = page();
    assert.equal(settlement.total, 2);
    assert.ok(settlement.items.every(({ settlementOnly, inviteHere }) => settlementOnly && !inviteHere));
    assert.equal(settlement.items.find((card) => card.ownerEntityId === sibling.ownerEntityId).latestStatement.remittedMinor, 100);
    assert.equal(financialState(), beforePreparation);
    assert.equal(snapshots(), exactSnapshots);
    console.log(JSON.stringify({ postgres, migrations, totalRelationships: 56, pageSizes, exactFinancialProjection: true,
      retainedSettlementRows: settlement.total, oncePerOwnerInvitation: true, scopedInvitationDelivery: true,
      staleAndForeignCursorRejected: true, scopedPermissionsPreserved: true, readSideEffects: 0 }));
    return;
  }

  console.log(JSON.stringify({ postgres, migrations, latestAvailableMinor: 0, totalBeforeMinor: 155000, currentOlderVersion: 2,
    availableBeforeMinor: 100000, remainingOwnerPayableMinor: 55000, exactPages: 2, immutableStatements: true,
    foreignScopeDenied: true, supersededDenied: true, mfaRequired: true, exactReplay: true, providerCalls: 0,
    finalizedStatementVersions: 4, exactArchivePinned: true, historicalSuspensionChecked: true, historyReadSideEffects: 0,
    exactOlderDraftVersion: true, unchangedOriginalSnapshots: true, balancedCorrectionDelta: correctionEntries }));

  if (!process.argv.includes("--exact-context")) return;

  const contextSignature = "'public.get_operator_owner_statement_context(uuid,uuid,uuid)'";
  assert.equal(sql(`select has_function_privilege('authenticated',${contextSignature},'execute')
    and not has_function_privilege('anon',${contextSignature},'execute')
    and not has_function_privilege('service_role',${contextSignature},'execute');`), "t");
  const readContext = (site = property, entity = owner) => `get_operator_owner_statement_context(${org},${entity},${site})`;
  const exact = (user = admin, site = property, entity = owner) => command(user, readContext(site, entity), "aal1");
  const otherSite = quote(separateProperty);
  sql(`update public.organization_subscriptions set status='active' where organization_id=${org} and plan_code='pro';`);
  command(admin, `create_ownership_interest(${org},${otherSite},${owner},1,${quote(today)},null,${key()})`);
  assert.equal(exact(admin, otherSite).latestStatement, null);
  assert.equal(exact().settlementOnly, false);
  const extra = Array.from({ length: 6 }, (_, index) => command(admin,
    remittance(middle.statementSnapshotId, 100, `SYNTHETIC-SCOPED-${index}`)));
  const siblingReceipt = command(admin, `record_owner_remittance(${org},${quote(sibling.ownerEntityId)},${property},
    ${quote(siblingStatement.statementSnapshotId)},100,'USD',${quote(today)},'SYNTHETIC-SIBLING',${evidence},${key()})`);
  const beforeExact = financialState();
  const immutableBefore = snapshots();
  const projection = exact();
  const old = command(admin, `get_operator_owner_statement_workspace(${org})`, "aal1").owners
    .find((row) => row.ownerEntityId === ownerEntityId && row.propertyId === property.slice(1, -1));
  for (const field of ["organizationId", "ownerEntityId", "propertyId", "accountingBookId", "currencyCode", "settlementOnly",
    "settlementVerificationRequired", "ownerName", "propertyName", "effectiveFrom", "effectiveTo", "ownerPayableMinor",
    "latestStatement", "evidenceDocuments"]) assert.deepEqual(projection[field], old[field], field);
  const historyFive = command(admin, `get_operator_owner_remittance_history(${org},${owner},${property},null,null,5)`, "aal1");
  assert.equal(projection.remittances.length, 5);
  assert.deepEqual(projection.remittances, historyFive.items);
  assert.equal(projection.remittances[0].remittanceId, extra.at(-1).remittanceId);
  assert.equal(projection.remittances.some((item) => item.remittanceId === siblingReceipt.remittanceId), false);
  assert.deepEqual(exact(admin, property, quote(sibling.ownerEntityId)).remittances.map(({ remittanceId }) => remittanceId), [siblingReceipt.remittanceId]);
  assert.equal(exact(predecessor), null);
  assert.equal(exact(successor), null);
  assert.equal(exact(admin, property, key()), null);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${otherWorkspace}; select public.${readContext()};`), /ORGANIZATION_SCOPE_DENIED/);

  sql(`update public.organization_subscriptions set status='restricted',plan_code='free' where organization_id=${org};`);
  assert.deepEqual(exact(), { ...projection, settlementOnly: true, settlementVerificationRequired: true });
  assert.equal(command(admin, readContext()).settlementVerificationRequired, false);
  assert.equal(exact(admin, otherSite), null);
  sql(`update public.organization_subscriptions set status='active',plan_code='pro' where organization_id=${org};
    update public.organizations set status='suspended' where id=${org};`);
  assert.equal(exact(), null);
  assert.equal(financialState(), beforeExact);
  assert.equal(snapshots(), immutableBefore);
  console.log(JSON.stringify({ postgres, migrations, exactOwnerContext: true, samePayableAndNewestStatement: true,
    scopedCleanEvidencePreserved: true, recentRemittances: projection.remittances.length, exactHistoryReused: true,
    differentOwnerExcluded: true, restrictedExistingOnly: true, suspendedAndForeignDenied: true, immutableStatements: true,
    journalsAuditOutboxReadOnly: true }));
});
