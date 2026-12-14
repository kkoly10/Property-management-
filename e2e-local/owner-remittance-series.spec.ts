import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const remittances = "/api/v1/owner-remittances";
const key = () => quote(randomUUID());

test("records an external owner remittance on a selected earlier finalized series", async ({ page, browser, baseURL }, testInfo) => {
  const { sql, read, command, admin, successor, password, org, book, property, primaryProperty, separateProperty, owners, episode, today } = await prepareLocalMaintenance();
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
  postRent(end);
  const earlier = finalize(start, end, ownerEntityId, quote("Include the second posted rent charge"));
  const newest = finalize(today, today);
  const siblingStatement = finalize(start, end, sibling.ownerEntityId);
  expect(earlier).toMatchObject({ versionNumber: 2, netOwnerPositionMinor: 110000, statementSeriesId: prior.statementSeriesId });
  expect(newest.netOwnerPositionMinor).toBe(0);
  const snapshots = () => sql(`select jsonb_agg(to_jsonb(s) order by id) from reporting.owner_statement_snapshots s where organization_id=${org};`);
  const original = snapshots();

  await signIn(page, admin.email, password, "/app/documents");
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
  const path = `/app/owner-statements/${ownerEntityId}?propertyId=${primaryProperty}`;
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
    const outside = await page.request.get(`/app/owner-statements/${ownerEntityId}/history?${historyQuery}`);
    expect(outside.status()).toBe(404);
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

  const report = testInfo.outputPath("older-owner-remittance-evidence.json");
  await writeFile(report, JSON.stringify({ selectedVersion: earlier.versionNumber, newestAvailableMinor: 0, recordedMinor: 110000,
    exactReplay: true, balancedLedger: ledger, immutableStatementSha256: earlier.sha256Hex, supersededAndForeignRejected: true,
    exactReceiptHistory: true, neighboringPropertyDenied: true, originalFinalizedDownloads: 2,
    foreignStatementCursorDenied: true, exactOperatorContextAndRecentReceipt: true, providerCalls: 0,
    lostResponseStatus: 502, canonicalStatuses: attempts.map(({ status }) => status), liveAvailableBeforeRetryMinor: liveStatement.availableToRemitMinor,
    originalRemittanceId: receipt.remittanceId, originalJournalTransactionId: receipt.journalTransactionId,
    sameRequestKeyActorAndReceipt: true, oneAuditOutboxAndCompletedKey: true }, null, 2) + "\n");
  await testInfo.attach("older owner remittance evidence", { path: report, contentType: "application/json" });
});
