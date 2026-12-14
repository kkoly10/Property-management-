import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const remittances = "/api/v1/owner-remittances";
const ownerCsv = (snapshotId: string) => `/api/v1/owner-statements/${snapshotId}/export`;
const finalizeStatementPath = "/api/v1/owner-statements/finalize";
type StatementConfirmation = { statementSnapshotId: string; statementSeriesId: string; versionNumber: number;
  netOwnerPositionMinor: number; sha256Hex: string };
const key = () => quote(randomUUID());

test("records an external owner remittance on a selected earlier finalized series", async ({ page, browser, baseURL }, testInfo) => {
  const { sql, read, command, admin, successor, password, org, book, property, primaryProperty, separateProperty, owners, episode, today, nonce } = await prepareLocalMaintenance();
  const [{ ownerEntityId }, sibling] = owners;
  const schedule = quote(episode.chargeScheduleId);
  const [start, end] = sql("select current_date-12,current_date-11;").split("|");
  // Set dates in this isolated fixture. The existing recurring and statement commands post all entries.
  sql(`update public.charge_schedules set starts_on=${quote(start)} where organization_id=${org} and id=${schedule};`);
  function postRent(on: string) {
    sql(`update public.charge_schedules set next_run_on=${quote(on)} where organization_id=${org} and id=${schedule};`);
    const posted = read<{ generatedCount: number }>(`set role service_role; select public.generate_recurring_charges(
      ${quote(on)},array[${schedule}]::uuid[],${key()});`);
    expect(posted.generatedCount).toBe(1);
  }
  function finalize(from: string, to: string, entity = ownerEntityId, reason = "null") {
    const args = [org, book, quote(entity), property, quote(from), quote(to)].join(",");
    const draft = command(admin, `get_owner_statement_draft(${args})`);
    return command(admin, `finalize_owner_statement(${args},${quote(draft.sha256Hex)},${key()},${reason})`);
  }
  postRent(start);
  const prior = finalize(start, end);
  const newest = finalize(today, today);
  expect(newest.netOwnerPositionMinor).toBe(0);
  const path = `/app/owner-statements/${ownerEntityId}?propertyId=${primaryProperty}`;
  await signIn(page, admin.email, password, "/app/documents");
  await page.goto(path);
  await expect(page).toHaveURL((url) => url.pathname + url.search === path);
  const earlier = await test.step("finalize a changed older period without replacing the newest statement", async () => {
    const reason = "Include the second posted rent charge";
    const originalCsvs = await Promise.all([prior, newest].map(async (snapshot) => {
      const original = await page.request.get(ownerCsv(snapshot.statementSnapshotId));
      expect(original.status()).toBe(200);
      return original.text();
    }));
    const recalculate = async () => {
      await page.getByLabel("Period start").fill(start);
      await page.getByLabel("Period end").fill(end);
      await page.getByRole("button", { name: "Recalculate", exact: true }).click();
    };
    await expect(page.getByText(`Latest finalized period: ${today} – ${today}`, { exact: true })).toBeVisible();
    await recalculate();
    await expect(page.getByText("This calculation is already finalized", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download finalized version 1 CSV" })).toHaveAttribute("href", ownerCsv(prior.statementSnapshotId));
    await expect(page.getByRole("button", { name: "Finalize immutable snapshot" })).toHaveCount(0);

    postRent(end);
    await recalculate();
    await expect(page.getByText("Correcting version 1 for this period", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download finalized version 1 CSV" })).toHaveAttribute("href", ownerCsv(prior.statementSnapshotId));
    const finalizeButton = page.getByRole("button", { name: "Finalize immutable snapshot" });
    await expect(finalizeButton).toBeDisabled();
    await page.getByLabel("Correction reason").fill(reason);
    const { organizationId: alternateId } = read<{ organizationId: string }>(`set role service_role; select public.create_organization_as_actor(
      ${quote(admin.id)},'Synthetic statement alternate',${quote(`statement-review-alt-${nonce}`)},'property_manager','US','en-US','America/New_York',
      'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()});`);
    const originalId = org.slice(1, -1);
    const switcher = await page.context().newPage();
    async function selectWorkspace(organizationId: string) {
      const chooser = switcher.getByTestId("organization-context-unselected");
      const options = await chooser.isVisible() ? chooser : switcher.getByTestId("organization-switcher-options");
      await options.locator(`button[name="organizationId"][value="${organizationId}"]`).click();
      await expect(switcher.getByTestId("organization-switcher")).toHaveAttribute("data-active-organization-id", organizationId);
    }

    const captured: { key: string; actor: string; body: string; status: number; receipt: unknown }[] = [];
    const intercepted = `**${finalizeStatementPath}`;
    const denial = page.getByText("The signed-in account or workspace changed. Return to the original account and workspace to continue.", { exact: true });
    const unconfirmed = page.getByText("Finalization could not be confirmed", { exact: true });
    const retry = page.getByRole("button", { name: "Retry the same finalization", exact: true });
    let lost = false;
    await page.route(intercepted, async (route) => {
      const request = route.request();
      const upstream = await route.fetch({ maxRetries: 0 });
      captured.push({ key: request.headers()["idempotency-key"] ?? "", actor: request.headers()["x-crecy-expected-actor-id"] ?? "",
        body: request.postData() ?? "", status: upstream.status(), receipt: await upstream.json() });
      if (!lost && upstream.status() === 201) {
        lost = true;
        await route.fulfill({ status: 502, json: { error: "Synthetic gateway interruption after confirmed finalization" } });
      } else await route.fulfill({ response: upstream });
    });
    function correctionEffects(idempotencyKey: string) {
      return read<{ versions: number; journals: number; audit: number; finalizedOutbox: number; notificationOutbox: number; completedKeys: number }>(`
        with newer as (select id from reporting.owner_statement_snapshots where organization_id=${org} and statement_series_id=${quote(prior.statementSeriesId)}
          and version_number>${prior.versionNumber})
        select jsonb_build_object(
          'versions',(select count(*) from newer),
          'journals',(select count(*) from public.journal_transactions where organization_id=${org} and source_type='owner_statement_snapshot'
            and transaction_type='owner_statement_accrual_correction' and source_id in(select id from newer)),
          'audit',(select count(*) from audit.audit_events where organization_id=${org} and action_code='owner_statement.finalized'
            and resource_id in(select id from newer)),
          'finalizedOutbox',(select count(*) from private.outbox_events where organization_id=${org} and event_type='owner_statement.finalized'
            and aggregate_id in(select id from newer)),
          'notificationOutbox',(select count(*) from private.outbox_events where organization_id=${org} and event_type='notification.requested'
            and aggregate_id in(select id from newer)),
          'completedKeys',(select count(*) from private.idempotency_records where organization_id in (${org},${quote(alternateId)})
            and route='FinalizeOwnerStatement' and state='completed' and actor_scope=${quote(`user:${admin.id}`)} and idempotency_key=${quote(idempotencyKey)}));`);
    }

    let corrected: StatementConfirmation;
    try {
      await switcher.goto("/app");
      await selectWorkspace(alternateId);
      await finalizeButton.click();
      await expect(denial).toBeVisible();
      await expect(page.getByLabel("Correction reason")).toBeEnabled();
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({ status: 409, actor: admin.id, receipt: { code: "REVIEW_SCOPE_CHANGED" } });
      expect(captured[0].key).toMatch(/^[0-9a-f-]{36}$/);
      expect(correctionEffects(captured[0].key)).toEqual({ versions: 0, journals: 0, audit: 0, finalizedOutbox: 0, notificationOutbox: 0, completedKeys: 0 });

      await selectWorkspace(originalId);
      await finalizeButton.click();
      await expect(unconfirmed).toBeVisible();
      await expect(page.getByLabel("Correction reason")).toBeDisabled();
      expect(captured.map(({ status }) => status)).toEqual([409, 201]);
      corrected = captured[1].receipt as StatementConfirmation;
      const committed = correctionEffects(captured[0].key);
      expect(committed).toEqual({ versions: 1, journals: 1, audit: 1, finalizedOutbox: 1, notificationOutbox: 1, completedKeys: 1 });

      await selectWorkspace(alternateId);
      await retry.click();
      await expect(denial).toBeVisible();
      await expect(unconfirmed).toBeVisible();
      await expect(page.getByLabel("Period start")).toBeDisabled();
      expect(correctionEffects(captured[0].key)).toEqual(committed);

      await selectWorkspace(originalId);
      await retry.click();
      await expect(page.getByText("Statement finalized", { exact: true })).toBeVisible();
      expect(captured.map(({ status }) => status)).toEqual([409, 201, 409, 201]);
      const requestBytes = ({ key, actor, body }: typeof captured[number]) => ({ key, actor, body });
      expect(captured.map(requestBytes)).toEqual(Array.from({ length: 4 }, () => requestBytes(captured[0])));
      expect(captured[3]).toEqual(captured[1]);
      expect(correctionEffects(captured[0].key)).toEqual(committed);
      expect(JSON.parse(captured[0].body)).toMatchObject({ organizationId: originalId, correctionReason: reason,
        periodStart: start, periodEnd: end, ownerEntityId, propertyId: primaryProperty, accountingBookId: book.slice(1, -1),
        expectedCalculationHash: corrected.sha256Hex });
      await testInfo.attach("owner-statement-correction-review", { contentType: "application/json", body: JSON.stringify({
        snapshotId: corrected.statementSnapshotId, priorSnapshotId: prior.statementSnapshotId, reviewScope: originalId, reviewActorId: admin.id,
        digest: corrected.sha256Hex, key: captured[0].key, statuses: captured.map(({ status }) => status),
        lostHttpStatus: 502, sameRequestAndReceipt: true, initialDeniedEffects: 0, committed,
      }) });
    } finally {
      await page.unroute(intercepted);
      await switcher.close();
    }
    expect(corrected).toMatchObject({ versionNumber: 2, netOwnerPositionMinor: 110000, statementSeriesId: prior.statementSeriesId });
    expect(corrected.sha256Hex).not.toBe(prior.sha256Hex);
    expect(read(`select jsonb_build_object('supersedes',supersedes_snapshot_id,'reason',correction_reason)
      from reporting.owner_statement_snapshots where organization_id=${org} and id=${quote(corrected.statementSnapshotId)};`))
      .toEqual({ supersedes: prior.statementSnapshotId, reason });
    expect(read(`select jsonb_object_agg(code,signed) from (
      select a.account_code as code,sum(e.debit_minor-e.credit_minor) as signed
      from public.journal_transactions j join public.journal_entries e on e.organization_id=j.organization_id and e.journal_transaction_id=j.id
      join public.ledger_accounts a on a.organization_id=e.organization_id and a.accounting_book_id=e.accounting_book_id and a.id=e.ledger_account_id
      where j.organization_id=${org} and j.source_id=${quote(corrected.statementSnapshotId)} and j.source_type='owner_statement_snapshot'
        and j.transaction_type='owner_statement_accrual_correction' and e.owner_entity_id=${quote(ownerEntityId)}
        and e.accounting_book_id=${book} and e.property_id=${property} group by a.account_code) entries;`))
      .toEqual({ 2100: -55000, 3905: 55000 });
    for (const [index, snapshot] of [prior, newest].entries()) {
      const retained = await page.request.get(ownerCsv(snapshot.statementSnapshotId));
      expect(retained.status()).toBe(200);
      expect(originalCsvs[index]).toContain("Current owner payable,550.00\r\n");
      // The export includes live payable separately from the original snapshot fields and digest.
      expect(await retained.text()).toBe(originalCsvs[index].replace("Current owner payable,550.00\r\n", "Current owner payable,1100.00\r\n"));
    }
    return corrected;
  });
  const siblingStatement = finalize(start, end, sibling.ownerEntityId);
  const snapshots = () => sql(`select jsonb_agg(to_jsonb(s) order by id) from reporting.owner_statement_snapshots s where organization_id=${org};`);
  const original = snapshots();

  await page.goto("/app/documents");
  const bytes = syntheticPdf("Synthetic external receipt for the earlier statement");
  await page.getByLabel("Document type").selectOption({ label: "Owner remittance evidence" });
  await page.getByLabel("Location").selectOption(primaryProperty);
  await page.getByLabel("Title").fill("Synthetic earlier owner receipt");
  await page.locator("#document-file").setInputFiles({ name: "earlier-owner-receipt.pdf", mimeType: "application/pdf", buffer: bytes });
  const finalizing = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
  await page.getByRole("button", { name: "Upload securely" }).click();
  const uploaded = await finalizing;
  expect(uploaded.status()).toBe(201);
  const { documentId, versionId } = await uploaded.json() as { documentId: string; versionId: string };
  const scan = key();
  const { jobs } = read<{ jobs: { documentVersionId: string; documentScanJobId: string }[] }>(
    `set role service_role; select public.claim_document_scan_jobs(15,${scan});`);
  const job = jobs.find(({ documentVersionId }) => documentVersionId === versionId);
  if (!job) throw new Error("The synthetic remittance evidence was not available for scanning.");
  const digest = createHash("sha256").update(bytes).digest("hex");
  sql(`set role service_role; select public.complete_document_scan_attempt(${quote(job.documentScanJobId)},${scan},
    'clean',${quote(digest)},'connected_fixture',${key()});`);

  sql(`update public.organization_subscriptions set status='restricted' where organization_id=${org} and plan_code='pro';`);
  const selected = `${path}&statementId=${earlier.statementSnapshotId}`;
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Owner settlement" })).toBeVisible();
  await expect(page.getByText(`${today} – ${today} · v1`, { exact: true })).toBeVisible();
  await expect(page.getByText("Total owner payable", { exact: true }).locator("..").getByText("$1,100.00", { exact: true })).toBeVisible();
  await expect(page.getByText("Available on selected statement", { exact: true }).locator("..").getByText("$0.00", { exact: true })).toBeVisible();
  await test.step("recover the original superseded and zero-payable finalized snapshots", async () => {
    const historyQuery = new URLSearchParams({ propertyId: primaryProperty, bookId: book.slice(1, -1) });
    const historyPath = `/app/owner-statements/${ownerEntityId}/history?${historyQuery}`;
    const link = page.getByRole("link", { name: "Finalized statement history", exact: true });
    await expect(link).toHaveAttribute("href", historyPath);
    await link.click();
    const versions = page.getByRole("list", { name: "Finalized statement versions" });
    await expect(versions.getByRole("listitem")).toHaveCount(3);
    await expect(versions.getByText("Superseded", { exact: true })).toBeVisible();
    for (const [snapshot, from, to, position] of [[prior, start, end, "550.00"], [newest, today, today, "0.00"]] as const) {
      const exportPath = `/api/v1/owner-statements/${snapshot.statementSnapshotId}/export`;
      await expect(versions.getByRole("link", { name: `Download statement ${from} to ${to}, version 1` })).toHaveAttribute("href", exportPath);
      const downloaded = await page.request.get(exportPath);
      expect(downloaded.status()).toBe(200);
      const csv = await downloaded.text();
      expect(csv).toContain(`Integrity SHA-256,${snapshot.sha256Hex}`);
      expect(csv).toContain(`Net owner position,${position}`);
    }
    await expect(page.getByRole("button", { name: "Record funds paid outside Crecy" })).toHaveCount(0);
    await page.goto(`${historyPath}&after=finalized-statements.${siblingStatement.statementSnapshotId}`);
    await expect(page.getByText("Statement page unavailable", { exact: true })).toBeVisible();
    await expect(versions).toHaveCount(0);
    historyQuery.set("propertyId", separateProperty);
    const outsideUrl = new URL(`/app/owner-statements/${ownerEntityId}/history?${historyQuery}`, page.url()).href;
    const outside = await page.context().newPage();
    try {
      const response = await outside.goto(outsideUrl);
      if (!response) throw new Error("The denied statement destination did not return a navigation response.");
      expect(response.request().redirectedFrom()).toBeNull();
      // Next can stream its not-found document after sending HTTP 200 headers.
      expect([404, 200]).toContain(response.status());
      await expect(outside.getByText("This page could not be found.", { exact: true })).toBeVisible();
      await expect(outside).toHaveURL(outsideUrl);
      await expect(outside.getByRole("heading", { name: "Finalized statement history", exact: true })).toHaveCount(0);
      await expect(outside.getByRole("list", { name: "Finalized statement versions" })).toHaveCount(0);
      await expect(outside.locator('a[href^="/api/v1/owner-statements/"][href$="/export"]')).toHaveCount(0);
      await expect(outside.getByText("Net owner position")).toHaveCount(0);
      await expect(outside.getByText(/^\$(?:550|1,100)\.00$/)).toHaveCount(0);
      const html = await response.text();
      const disclosed = [prior, newest, earlier, siblingStatement].some(({ statementSnapshotId, sha256Hex }) =>
        html.includes(statementSnapshotId) || html.includes(sha256Hex));
      expect(disclosed, "No synthetic statement ID or digest appears in the denied document").toBe(false);
    } finally {
      await outside.close();
    }
    await page.getByRole("link", { name: "Owner statement", exact: true }).click();
    expect(snapshots()).toBe(original);
  });

  for (const inaccessible of [prior.statementSnapshotId, siblingStatement.statementSnapshotId]) {
    await page.goto(`${path}&statementId=${inaccessible}`);
    await expect(page.getByText("Selected statement unavailable", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Record funds paid outside Crecy" })).toHaveCount(0);
    await page.getByRole("link", { name: "Use newest statement" }).click();
  }
  await page.getByRole("link", { name: `Select statement for ${start} – ${end}, version 2` }).click();
  await expect(page).toHaveURL((url) => url.pathname + url.search === selected);
  await expect(page.getByLabel("Amount (USD)")).toBeDisabled();
  await page.getByRole("link", { name: "Verify with your authenticator" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === selected);
  await enrollLocalAuthenticator(page);
  await expect(page).toHaveURL((url) => url.pathname + url.search === selected);

  await page.getByLabel("Amount (USD)").fill("1100.00");
  await page.getByLabel("Paid date").fill(today);
  await page.getByLabel("External reference").fill("SYNTHETIC-EARLIER-SERIES-FULL");
  await page.getByLabel("Payment evidence").selectOption(documentId);
  const attempts: { key: string; actor: string; body: string; status: number; receipt: { remittanceId: string;
    publicReference: string; journalTransactionId: string; statementSnapshotId: string; availableOwnerPayableMinor: number } }[] = [];
  await page.route(`**${remittances}`, async (route) => {
    const request = route.request();
    const response = await route.fetch();
    const receipt = await response.json();
    attempts.push({ key: request.headers()["idempotency-key"], actor: request.headers()["x-crecy-expected-actor-id"],
      body: request.postData()!, status: response.status(), receipt });
    if (attempts.length === 1 && response.status() === 201) {
      await route.fulfill({ status: 502, json: { error: "Synthetic gateway lost the committed response." } });
    } else {
      await route.fulfill({ response });
    }
  });
  await page.getByRole("button", { name: "Record funds paid outside Crecy" }).click();
  await expect(page.getByText("Remittance could not be confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText("Remittance not recorded", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Amount (USD)")).toBeDisabled();
  expect(attempts).toHaveLength(1);
  const [committed] = attempts;
  expect(committed.status).toBe(201);
  expect(committed.actor).toBe(admin.id);
  expect(committed.key).toMatch(/^[\da-f-]{36}$/);
  const body = JSON.parse(committed.body);
  expect(body).toEqual({ organizationId: org.slice(1, -1), ownerEntityId, propertyId: primaryProperty,
    statementSnapshotId: earlier.statementSnapshotId, amountMinor: 110000, currencyCode: "USD", paidOn: today,
    evidenceDocumentId: documentId, externalReference: "SYNTHETIC-EARLIER-SERIES-FULL" });
  const receipt = committed.receipt;
  expect(receipt).toMatchObject({ statementSnapshotId: earlier.statementSnapshotId, availableOwnerPayableMinor: 0 });
  const { selected: liveStatement } = command(admin, `get_operator_owner_remittance_statement_series(${org},${quote(ownerEntityId)},
    ${property},${book},${quote(earlier.statementSnapshotId)},null,20)`);
  expect(liveStatement).toMatchObject({ statementSnapshotId: earlier.statementSnapshotId, availableToRemitMinor: 0 });
  expect(sql(`select count(*) from public.owner_remittance_records where organization_id=${org};`)).toBe("1");
  await page.getByRole("button", { name: "Retry the same remittance", exact: true }).click();
  await expect(page.getByText("External remittance recorded", { exact: true })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(committed);
  await expect(page.getByText(`${start} – ${end} · v2`, { exact: true })).toHaveCount(1);
  await expect(page.getByText("Available on selected statement", { exact: true }).locator("..").getByText("$0.00", { exact: true })).toBeVisible();
  expect(snapshots()).toBe(original);
  const ledger = read(`select jsonb_object_agg(a.account_code,e.debit_minor-e.credit_minor) from public.journal_entries e
    join public.ledger_accounts a on a.organization_id=e.organization_id and a.accounting_book_id=e.accounting_book_id and a.id=e.ledger_account_id
    where e.organization_id=${org} and e.accounting_book_id=${book} and e.property_id=${property} and e.owner_entity_id=${quote(ownerEntityId)}
      and e.journal_transaction_id=${quote(receipt.journalTransactionId)};`);
  expect(ledger).toEqual({ 1040: -110000, 2100: 110000 });
  expect(sql(`select count(*) from public.owner_remittance_records where organization_id=${org};`)).toBe("1");
  const receiptId = quote(receipt.remittanceId);
  const witnesses = read(`select jsonb_build_object(
    'audit',(select count(*) from audit.audit_events where organization_id=${org} and resource_id=${receiptId} and action_code='owner_remittance.recorded'),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org} and aggregate_id=${receiptId} and event_type='owner_remittance.recorded'),
    'completedKeys',(select count(*) from private.idempotency_records where organization_id=${org} and route='RecordOwnerRemittance' and resource_id=${receiptId}
      and state='completed' and actor_scope=${quote(`user:${admin.id}`)} and idempotency_key=${quote(committed.key)}));`);
  expect(witnesses).toEqual({ audit: 1, outbox: 1, completedKeys: 1 });
  expect(sql(`select count(*) from public.payment_attempts where organization_id=${org};`)).toBe("0");

  await test.step("recover the exact external receipt without widening property authority", async () => {
    const history = `/app/owner-statements/${ownerEntityId}/remittances?propertyId=${primaryProperty}`;
    const detail = `${history}&receipt=${receipt.remittanceId}`;
    await expect(page.getByRole("link", { name: receipt.publicReference, exact: true })).toHaveAttribute("href", detail);
    const recorded = page.getByRole("link", { name: "View recorded remittance" });
    await expect(recorded).toHaveAttribute("href", detail);
    await recorded.click();
    await expect(page.getByRole("heading", { name: receipt.publicReference, exact: true })).toBeVisible();
    await expect(page.getByText("Recorded as paid outside Crecy", { exact: true })).toBeVisible();
    await expect(page.getByText("SYNTHETIC-EARLIER-SERIES-FULL", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download linked statement CSV" }))
      .toHaveAttribute("href", `/api/v1/owner-statements/${earlier.statementSnapshotId}/export`);
    await page.getByRole("link", { name: "Remittance history" }).click();
    await expect(page.getByRole("link", { name: receipt.publicReference, exact: true })).toHaveAttribute("href", detail);

    const otherContext = await browser.newContext({ baseURL });
    try {
      const other = await otherContext.newPage();
      await signIn(other, successor.email, password, "/app/maintenance");
      const unavailable = await other.request.get(detail);
      expect(unavailable.status()).toBe(404);
      expect(await unavailable.text()).not.toContain(receipt.publicReference);
      await other.goto(path);
      await expect(other.getByRole("heading", { name: "Owner settlement", exact: true })).toHaveCount(0);
      await expect(other.getByRole("button", { name: "Record funds paid outside Crecy", exact: true })).toHaveCount(0);
      await expect(other.getByRole("link", { name: receipt.publicReference, exact: true })).toHaveCount(0);
    } finally {
      await otherContext.close();
    }
    expect(snapshots()).toBe(original);
    expect(sql(`select count(*) from public.owner_remittance_records where organization_id=${org};`)).toBe("1");
  });

  await test.step("page eligible owner properties and retain the exact settlement after a downgrade", async () => {
    const register = "/app/owner-statements";
    const firstProperty = key();
    const sharedOwner = key();
    const sharedName = "ZZZ shared owner";
    sql(`update public.organization_subscriptions set status='active' where organization_id=${org};
      insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,
        name,property_type,country_code,locality,address_line1,time_zone,status)
      select ${firstProperty},organization_id,operating_entity_id,accounting_book_id,country_profile_id,
        'AAA First statement property',property_type,country_code,locality,'43 Fixture Street',time_zone,'active'
      from public.properties where organization_id=${org} and id=${property};
      with owners as (
        insert into public.owner_entities(organization_id,display_name,entity_type)
        select ${org},'Synthetic tied owner','person' from generate_series(1,26) returning id
      )
      insert into public.ownership_interests(organization_id,property_id,owner_entity_id,ownership_fraction,effective_from)
      select ${org},${quote(separateProperty)},id,0.001,current_date from owners;
      insert into public.owner_entities(id,organization_id,display_name,entity_type,email)
      values(${sharedOwner},${org},${quote(sharedName)},'person','shared-statement-fixture@example.invalid');
      insert into public.ownership_interests(organization_id,property_id,owner_entity_id,ownership_fraction,effective_from)
      values (${org},${firstProperty},${sharedOwner},0.1,current_date),(${org},${quote(separateProperty)},${sharedOwner},0.1,current_date);`);

    await page.goto(register);
    const cards = page.getByRole("article");
    const sharedCard = cards.filter({ has: page.getByRole("heading", { name: sharedName, exact: true }) });
    const originalCard = cards.filter({ has: page.getByRole("heading", { name: "Fixture owner A", exact: true }) });
    await expect(page.getByText(/30 owner\/property relationships/)).toBeVisible();
    await expect(cards).toHaveCount(25);
    await expect(sharedCard.getByRole("button", { name: "Invite owner to portal" })).toBeVisible();
    await expect(originalCard.getByRole("link", { name: "Manage statement" })).toHaveAttribute("href", path);
    await expect(originalCard.getByRole("link", { name: "CSV", exact: true })).toHaveAttribute("href", ownerCsv(newest.statementSnapshotId));
    const nextLink = page.getByRole("link", { name: "Next page", exact: true });
    const nextPath = await nextLink.getAttribute("href");
    if (!nextPath) throw new Error("The statement register did not provide a continuation path.");
    await nextLink.click();
    await expect(cards).toHaveCount(5);
    await expect(page.getByText(/30 owner\/property relationships/)).toBeVisible();
    await expect(sharedCard).toBeVisible();
    await expect(sharedCard.getByRole("button", { name: "Invite owner to portal" })).toHaveCount(0);

    const scopedContext = await browser.newContext({ baseURL });
    try {
      const scoped = await scopedContext.newPage();
      await signIn(scoped, successor.email, password, register);
      await expect(scoped.getByText("No owner/property relationships are ready for statement preparation.")).toBeVisible();
      await scoped.goto(nextPath);
      await expect(scoped.getByText("Statement preparation page unavailable", { exact: true })).toBeVisible();
      await expect(scoped.getByRole("article")).toHaveCount(0);
    } finally {
      await scopedContext.close();
    }

    sql(`update public.organization_subscriptions set plan_code='free',status='restricted' where organization_id=${org};`);
    await page.goto(nextPath);
    await expect(page.getByText("Statement preparation page unavailable", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Return to the first page", exact: true }).click();
    await expect(page.getByText(/2 owner\/property relationships/)).toBeVisible();
    await expect(cards).toHaveCount(2);
    await expect(originalCard.getByRole("link", { name: "Review settlement" })).toHaveAttribute("href", path);
    await expect(originalCard.getByRole("link", { name: "CSV", exact: true })).toHaveAttribute("href", ownerCsv(newest.statementSnapshotId));
    expect(snapshots()).toBe(original);
    expect(sql(`select count(*) from public.owner_remittance_records where organization_id=${org};`)).toBe("1");
    await testInfo.attach("owner-statement-preparation-readback", { contentType: "application/json", body: JSON.stringify({
      totalRelationships: 30, pageSizes: [25, 5], oncePerOwnerInvitation: true, scopedPermissionsPreserved: true,
      staleCursorRecovered: true, retainedSettlementRows: 2, exactSettlementLink: true, exactStatementSnapshotId: newest.statementSnapshotId,
      financialReadSideEffects: 0,
    }) });
  });

  const report = testInfo.outputPath("older-owner-remittance-evidence.json");
  await writeFile(report, JSON.stringify({ selectedVersion: earlier.versionNumber, newestAvailableMinor: 0, recordedMinor: 110000,
    exactReplay: true, balancedLedger: ledger, immutableStatementSha256: earlier.sha256Hex, supersededAndForeignRejected: true,
    exactReceiptHistory: true, neighboringPropertyDenied: true, originalFinalizedDownloads: 2,
    browserOlderVersionCorrection: { snapshotId: earlier.statementSnapshotId, supersedes: prior.statementSnapshotId,
      unchangedNewest: newest.statementSnapshotId, unchangedOriginalCsvSnapshotFields: true, exactBalancedDeltaMinor: 55000 },
    foreignStatementCursorDenied: true, exactOperatorContextAndRecentReceipt: true, providerCalls: 0,
    lostResponseStatus: 502, canonicalStatuses: attempts.map(({ status }) => status), liveAvailableBeforeRetryMinor: liveStatement.availableToRemitMinor,
    originalRemittanceId: receipt.remittanceId, originalJournalTransactionId: receipt.journalTransactionId,
    sameRequestKeyActorAndReceipt: true, oneAuditOutboxAndCompletedKey: true }, null, 2) + "\n");
  await testInfo.attach("older owner remittance evidence", { path: report, contentType: "application/json" });
});
