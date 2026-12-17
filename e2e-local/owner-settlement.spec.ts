import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { prepareMaintenancePostgresFixture, quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";

const databaseUrl = process.env.CRECY_OWNER_SETTLEMENT_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const listPath = "/app/owner-statements";
const recordPath = "/api/v1/owner-remittances";
const grantPath = "/api/v1/documents/upload-grants";
const documentType = "owner_remittance_evidence";

function localSql(url: string, statement: string) {
  if (url !== databaseUrl || new URL(url).hostname !== "127.0.0.1" || new URL(apiOrigin).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Owner settlement qualification requires its selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", url, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return result.stdout.trim();
}

async function signIn(page: Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.goto(next);
}

test("historical settlement and resident receipts survive canceled and recovered billing", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3192");
  const sql = (statement: string) => localSql(databaseUrl, statement);
  const read = <T>(statement: string) => JSON.parse(sql(statement)) as T;
  const service = <T>(call: string) => read<T>(`set role service_role; select to_jsonb(public.${call});`);
  const postgresVersion = sql("show server_version;");
  expect(postgresVersion).toMatch(/^17\./);
  const localAdmin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().replaceAll("-", "").slice(0, 12);
  const password = `fixture-${randomUUID()}`;
  const identities = [];
  for (const label of ["admin", "same-property", "other-property", "owner-a", "owner-b", "resident"]) {
    const email = `historical-settlement-${label}-${nonce}@example.invalid`;
    const result = await localAdmin.auth.admin.createUser({ email, password, email_confirm: true });
    if (!result.data.user?.email_confirmed_at || result.error) throw new Error(`Could not create synthetic identity ${label}.`);
    identities.push({ id: result.data.user.id, email });
  }
  const { admin, predecessor, successor, ownerA, ownerB, resident, owners, property, primaryProperty, separateProperty, episode, book,
    org, today, command } = prepareMaintenancePostgresFixture(localSql, databaseUrl, identities);
  const ownerId = owners[0].ownerEntityId;
  const organizationId = org.slice(1, -1);
  const ownerPath = `${listPath}/${ownerId}?propertyId=${primaryProperty}`;
  const exportPath = (id: string) => `/api/v1/owner-statements/${id}/export`;
  const remittance = { amountMinor: 12525, currencyCode: "USD", paidOn: today, externalReference: `SYNTHETIC-${nonce}` };
  const rent = service<{ generatedCount: number; chargeIds: string[] }>(`generate_recurring_charges(${quote(today)},
    array[${quote(episode.chargeScheduleId)}]::uuid[],${quote(`historical-settlement-rent-${nonce}`)})`);
  expect(rent.generatedCount).toBe(1);
  const [chargeId] = rent.chargeIds;
  expect(chargeId).toMatch(/^[0-9a-f-]{36}$/);
  const [original, sibling] = owners.map(({ ownerEntityId }) => {
    const args = `${org},${book},${quote(ownerEntityId)},${property},${quote(today)},${quote(today)}`;
    const draft = command(admin, `get_owner_statement_draft(${args})`);
    expect(draft).toMatchObject({ netOwnerPositionMinor: 55000, incomeMinor: 55000, managementFeeMinor: 0 });
    const finalized = command(admin, `finalize_owner_statement(${args},${quote(draft.sha256Hex)},${quote(randomUUID())})`);
    return { id: finalized.statementSnapshotId as string, sha256: draft.sha256Hex as string };
  });
  expect(original.sha256).toMatch(/^[0-9a-f]{64}$/);

  async function storeEvidence(title: string, site: string, type = documentType) {
    const bytes = syntheticPdf(title);
    const sha256 = digest(bytes);
    const filename = title.toLowerCase().replaceAll(" ", "-") + ".pdf";
    const grant = command(admin, `create_document_upload_grant(${org},'property',${quote(site)},${quote(type)},
      ${quote(title)},${quote(filename)},'application/pdf',${bytes.length},${quote(randomUUID())})`);
    const stored = await localAdmin.storage.from("private-documents").upload(grant.storagePath, bytes, { contentType: "application/pdf" });
    expect(stored.error).toBeNull();
    const finalized = service<{ documentId: string; versionId: string }>(`finalize_document(${quote(admin.id)},${quote(grant.grantId)},
      ${quote(sha256)},${quote(randomUUID())})`);
    return { ...finalized, title, sha256 };
  }
  const pendingEvidence = await storeEvidence("Synthetic unscanned receipt", primaryProperty);
  const siblingEvidence = await storeEvidence("Synthetic sibling property receipt", separateProperty);
  function markEvidenceClean(file: { versionId: string; sha256: string }) {
    const scanRun = `historical-settlement-${randomUUID()}`;
    const scans = service<{ jobs: { documentVersionId: string; documentScanJobId: string }[] }>(
      `claim_document_scan_jobs(10,${quote(scanRun)})`,
    );
    const job = scans.jobs.find(({ documentVersionId }) => documentVersionId === file.versionId);
    if (!job) throw new Error("A synthetic owner receipt was not queued for scanning.");
    service(`complete_document_scan_attempt(${quote(job.documentScanJobId)},${quote(scanRun)},'clean',${quote(file.sha256)},
      'connected_fixture',${quote(randomUUID())})`);
  }
  markEvidenceClean(siblingEvidence);
  const rentEvidence = await storeEvidence("Synthetic resident check", primaryProperty, "payment_evidence");
  markEvidenceClean(rentEvidence);
  const rentReference = `T25-HISTORICAL-CHECK-${nonce}`;
  const rentAmountMinor = 22500;
  const priorPayment = command(admin, `record_manual_payment(${org},${quote(episode.tenancyId)},'check',${rentAmountMinor},'USD',now(),
    'Synthetic prior resident check',${quote(rentEvidence.documentId)},${quote(JSON.stringify([{ chargeId, amountMinor: rentAmountMinor }]))}::jsonb,
    ${quote(rentReference)},${quote(randomUUID())})`);
  const residentReceiptPath = `/receipts/${priorPayment.receiptDocumentId}?from=resident-home`;
  const residentReceipt = () => command(resident, `get_payment_receipt(${quote(priorPayment.receiptDocumentId)})`);
  const originalResidentReceipt = residentReceipt();
  expect(originalResidentReceipt).toMatchObject({ paymentId: priorPayment.paymentId, externalReference: rentReference,
    amountMinor: rentAmountMinor, allocations: [expect.objectContaining({ chargeId, amountMinor: rentAmountMinor })] });
  const residentBalance = () => command(resident, "get_resident_balance_summary()").items
    .find((item: { tenancyId: string }) => item.tenancyId === episode.tenancyId).balanceMinor;
  expect(residentBalance()).toBe(87500);

  const billingAccount = quote(`acct_Settlement${nonce}`);
  const subscription = quote(`sub_Settlement${nonce}`);
  const customer = quote(`cus_Settlement${nonce}`);
  const price = quote(`price_Settlement${nonce}`);
  function reserveBilling(suffix: string) {
    const attempt = service<{ attemptId: string; customerId: string | null }>(`prepare_platform_billing_checkout(${quote(admin.id)},'aal2',${org},
      ${billingAccount},'US','pro','month',${price})`);
    expect(service(`record_platform_billing_checkout(${quote(attempt.attemptId)},${billingAccount},
      ${quote(`cs_test_Settlement${nonce}${suffix}`)},false)`)).toBe(true);
    return attempt;
  }
  const { attemptId } = reserveBilling("original");
  function applyBillingEvent(type: string, suffix: string, providerSubscription: string, status: string, paid: boolean, matchingAttempt = "null") {
    const event = quote(`evt_Settlement${nonce}${suffix}`);
    const match = service<{ attemptId: string; generation: string }>(`claim_platform_billing_event(${billingAccount},${event},
      ${quote(type)},${providerSubscription},${matchingAttempt})`);
    expect(match.attemptId).toBeTruthy();
    const apply = `apply_platform_billing_event(${billingAccount},${event},${quote(match.attemptId)},${match.generation},
      ${providerSubscription},${customer},${price},${quote(status)},${paid},now(),now()+interval '30 days',false)`;
    expect(service(apply)).toBe(true);
    expect(service(apply)).toBe(true);
  }
  const billingWorkspace = () => command(admin, `get_platform_billing_workspace(${org})`);
  const ownerRow = () => command(admin, `get_operator_owner_statement_workspace(${org})`).owners
    .find((owner: { ownerEntityId: string }) => owner.ownerEntityId === ownerId);
  applyBillingEvent("invoice.paid", "paid", subscription, "active", true, quote(attemptId));
  expect(billingWorkspace().status).toBe("active");
  expect(ownerRow().settlementOnly).toBe(false);
  applyBillingEvent("customer.subscription.deleted", "cancel", subscription, "canceled", true);
  expect(billingWorkspace().status).toBe("canceled");
  expect(ownerRow()).toMatchObject({ settlementOnly: true, ownerPayableMinor: 55000, latestStatement: { statementSnapshotId: original.id } });
  const statementBefore = () => read<unknown>(`select jsonb_agg(to_jsonb(s) order by s.id) from reporting.owner_statement_snapshots s
    where s.organization_id=${org} and s.id in (${quote(original.id)},${quote(sibling.id)});`);
  const snapshot = statementBefore();
  const financialState = () => read<Record<string, number>>(`select jsonb_build_object(
    'payments',(select count(*) from public.payments where organization_id=${org}),
    'attempts',(select count(*) from public.payment_attempts where organization_id=${org}),
    'connections',(select count(*) from public.provider_connections where organization_id=${org}),
    'mailDeliveries',(select count(*) from private.notification_deliveries d join private.notification_jobs j
      on j.id=d.notification_job_id where j.organization_id=${org}),
    'transactions',(select count(*) from public.journal_transactions where organization_id=${org}),
    'entries',(select count(*) from public.journal_entries where organization_id=${org}),
    'remittances',(select count(*) from public.owner_remittance_records where organization_id=${org}));`);
  const baseline = financialState();
  expect(baseline).toMatchObject({ transactions: 4, entries: 8, remittances: 0, payments: 1, attempts: 0, connections: 0, mailDeliveries: 0 });
  const contexts = await Promise.all(Array.from({ length: 6 }, () => browser.newContext({ baseURL })));
  const [page, samePropertyPage, otherPropertyPage, ownerPage, siblingOwnerPage, residentPage] = await Promise.all(contexts.map((context) => context.newPage()));
  try {
    const grantInput = { organizationId, parent: { type: "property", id: primaryProperty },
      documentType, title: "Synthetic original receipt", originalFilename: "owner-remittance.pdf", mimeType: "application/pdf" };
    const bytes = syntheticPdf(grantInput.title);
    const evidence = await test.step("upload settlement evidence to the exact property through private quarantine", async () => {
      await signIn(page, admin.email, password, "/app/documents");
      await page.getByLabel("Document type").selectOption({ label: "Owner remittance evidence" });
      await page.getByLabel("Title").fill(grantInput.title);
      await page.locator("#document-file").setInputFiles({ name: grantInput.originalFilename, mimeType: grantInput.mimeType, buffer: bytes });
      await page.getByRole("button", { name: "Upload securely" }).click();
      await expect(page.getByText("Choose the property for this owner remittance evidence.")).toBeVisible();

      await page.getByLabel("Location").selectOption(primaryProperty);
      const granted = page.waitForResponse((response) => new URL(response.url()).pathname === grantPath);
      const finalized = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
      await page.getByRole("button", { name: "Upload securely" }).click();
      const [grant, final] = await Promise.all([granted, finalized]);
      expect(grant.status()).toBe(201);
      expect(grant.request().postDataJSON()).toEqual({ ...grantInput, sizeBytes: bytes.length });
      expect(final.status()).toBe(201);
      await expect(page.getByText(/The document is quarantined/)).toBeVisible();
      const { documentId, versionId } = await final.json();
      const sha256 = digest(bytes);
      expect(read<unknown>(`select jsonb_build_object('scope',d.property_id,'type',d.document_type,'sha',v.sha256_hex,'scan',v.upload_status)
        from public.documents d join public.document_versions v on v.document_id=d.id and v.organization_id=d.organization_id
        where d.id=${quote(documentId)} and v.id=${quote(versionId)} and d.organization_id=${org};`))
        .toEqual({ scope: primaryProperty, type: documentType, sha: sha256, scan: "quarantined" });
      expect(ownerRow().evidenceDocuments).toEqual([]);
      markEvidenceClean({ versionId, sha256 });
      expect(ownerRow().evidenceDocuments).toEqual([expect.objectContaining({ documentId })]);
      return { documentId };
    });
    const body = { organizationId, ownerEntityId: ownerId, propertyId: primaryProperty, statementSnapshotId: original.id,
      ...remittance, evidenceDocumentId: evidence.documentId };
    const post = (contextPage: Page, data: Partial<typeof body> = {}, key: string = randomUUID()) => contextPage.request.post(recordPath, {
      data: { ...body, ...data }, headers: { "idempotency-key": key },
    });
    await test.step("keep the exact finalized statement readable and settlement controls gated at AAL1", async () => {
      await page.goto(listPath);
      const row = page.locator("article").filter({ has: page.getByRole("heading", { name: "Fixture owner A", exact: true }) });
      await expect(row.getByText(/Latest:.*v1.*550\.00/)).toBeVisible();
      await expect(row.getByRole("link", { name: "CSV" })).toHaveAttribute("href", exportPath(original.id));
      const csv = await page.request.get(exportPath(original.id));
      expect(csv.status()).toBe(200);
      expect(await csv.text()).toContain(`Integrity SHA-256,${original.sha256}`);
      expect(await csv.text()).toContain("Net owner position,550.00");
      await row.getByRole("link", { name: "Review settlement" }).click();
      await expect(page).toHaveURL((url) => url.pathname + url.search === ownerPath);
      await expect(page.getByRole("heading", { name: "Owner settlement", exact: true })).toBeVisible();
      await expect(page.getByText("Verify to record a payment")).toBeVisible();
      await expect(page.getByLabel("Amount (USD)", { exact: true })).toBeDisabled();
      await expect(page.getByLabel("Payment evidence", { exact: true })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Record funds paid outside Crecy" })).toBeDisabled();
      const rejected = await post(page);
      expect(rejected.status()).toBe(403);
      expect((await rejected.json()).error).toContain("Verify with your authenticator");
      expect(financialState()).toEqual(baseline);
    });

    await test.step("verify the exact MFA return and reject invalid external evidence or references", async () => {
      await page.getByRole("link", { name: "Verify with your authenticator" }).click();
      await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === ownerPath);
      await enrollLocalAuthenticator(page);
      await expect(page).toHaveURL((url) => url.pathname + url.search === ownerPath);
      await expect(page.getByRole("link", { name: "Verify with your authenticator" })).toHaveCount(0);
      const picker = page.getByLabel("Payment evidence", { exact: true });
      await expect(picker).toBeEnabled();
      await expect(picker.locator("option")).toHaveCount(1);
      await expect(picker).toHaveValue(evidence.documentId);
      await expect(page.getByLabel("External reference")).toHaveAttribute("required", "");
      const rejected = await Promise.all([
        post(page, { externalReference: "" }),
        post(page, { evidenceDocumentId: pendingEvidence.documentId }),
        post(page, { evidenceDocumentId: siblingEvidence.documentId }),
        post(page, { statementSnapshotId: sibling.id }),
      ]);
      expect(rejected.map((response) => response.status())).toEqual([422, 422, 422, 404]);
      expect((await rejected[0].json()).error).toContain("Enter the reference");
      for (const response of rejected.slice(1, 3)) expect((await response.json()).error).toContain("scanned-clean remittance evidence");
      expect(financialState()).toEqual(baseline);
    });

    await test.step("enforce staff and portal scope for historical settlement", async () => {
      await Promise.all([
        signIn(samePropertyPage, predecessor.email, password, "/app"),
        signIn(otherPropertyPage, successor.email, password, "/app"),
        signIn(ownerPage, ownerA.email, password, `/owner/statements/${original.id}`),
        signIn(siblingOwnerPage, ownerB.email, password, `/owner/statements/${sibling.id}`),
      ]);
      await expect(ownerPage.getByRole("link", { name: "Download CSV" })).toHaveAttribute("href", exportPath(original.id));
      expect((await ownerPage.request.get(exportPath(original.id))).status()).toBe(200);
      for (const [actor, deniedId] of [[ownerPage, sibling.id], [siblingOwnerPage, original.id]] as const) {
        const deniedExport = await actor.request.get(exportPath(deniedId));
        expect(deniedExport.status()).toBe(404);
        expect(deniedExport.headers()["content-type"]).toContain("application/json");
        expect(await deniedExport.json()).toEqual({ error: "That statement was not found." });
      }
      const staffRoutes = await Promise.all([samePropertyPage.goto(ownerPath), otherPropertyPage.goto(ownerPath)]);
      expect(staffRoutes.map((response) => response?.status())).toEqual([404, 404]);
      const foreignGrant = await otherPropertyPage.request.post(grantPath, {
        data: { ...grantInput, sizeBytes: bytes.length }, headers: { "idempotency-key": randomUUID() },
      });
      expect(foreignGrant.status()).toBe(403);
      const attempts = await Promise.all([samePropertyPage, otherPropertyPage, ownerPage, siblingOwnerPage].map((actor) => post(actor)));
      expect(attempts.map((response) => response.status())).toEqual([403, 403, 403, 403]);
      for (const response of attempts) expect((await response.json()).error).toContain("owner and finance management access");
      expect(financialState()).toEqual(baseline);
    });

    const settled = await test.step("record and replay one exact external remittance with a balanced journal", async () => {
      await page.getByLabel("Amount (USD)", { exact: true }).fill("125.25");
      await page.getByLabel("Paid date").fill(remittance.paidOn);
      await page.getByLabel("External reference").fill(remittance.externalReference);
      await page.getByLabel("Payment evidence", { exact: true }).selectOption(evidence.documentId);
      const responsePromise = page.waitForResponse((response) => new URL(response.url()).pathname === recordPath && response.request().method() === "POST");
      await page.getByRole("button", { name: "Record funds paid outside Crecy" }).click();
      const response = await responsePromise;
      expect(response.status(), await response.text()).toBe(201);
      expect(response.request().postDataJSON()).toEqual(body);
      const receipt = await response.json();
      expect(receipt).toMatchObject({ statementSnapshotId: original.id, amountMinor: 12525, availableOwnerPayableMinor: 42475 });
      const idempotencyKey = response.request().headers()["idempotency-key"];
      expect(idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
      const replay = await post(page, {}, idempotencyKey);
      expect(replay.status()).toBe(201);
      expect(await replay.json()).toEqual(receipt);
      await expect(page.getByText("External remittance recorded", { exact: true })).toBeVisible();
      await expect(page.getByText(remittance.externalReference, { exact: false })).toBeVisible();
      await expect(page.getByText("$424.75", { exact: true })).toHaveCount(2);
      expect(statementBefore()).toEqual(snapshot);

      const persisted = read<Record<string, unknown>>(`select to_jsonb(r) from public.owner_remittance_records r where r.id=${quote(receipt.remittanceId)};`);
      expect(persisted).toMatchObject({ organization_id: organizationId, accounting_book_id: book.slice(1, -1), owner_entity_id: ownerId,
        property_id: primaryProperty, statement_snapshot_id: original.id, evidence_document_id: evidence.documentId, amount_minor: 12525,
        paid_on: remittance.paidOn, paid_outside_crecy: true, external_reference: remittance.externalReference, recorded_by: admin.id });
      const postings = read<Record<string, number>>(`select jsonb_object_agg(a.account_code,e.debit_minor-e.credit_minor)
        from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id and a.organization_id=e.organization_id
        where e.organization_id=${org} and e.journal_transaction_id=${quote(receipt.journalTransactionId)};`);
      expect(postings).toEqual({ 1040: -12525, 2100: 12525 });
      expect(sql(`select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
        group by journal_transaction_id having sum(debit_minor-credit_minor)<>0) imbalanced;`)).toBe("0");
      expect(financialState()).toEqual({ ...baseline, transactions: baseline.transactions + 1, entries: baseline.entries + 2, remittances: 1 });
      const eventFilters = `where organization_id=${org} and aggregate_id=${quote(receipt.remittanceId)}`;
      const events = read<string[]>(`select jsonb_agg(event_type order by event_type) from private.outbox_events ${eventFilters};`);
      expect(events).toEqual(["notification.requested", "owner_remittance.recorded"]);
      expect(sql(`select count(*) from audit.audit_events where organization_id=${org} and resource_id=${quote(receipt.remittanceId)}
        and action_code='owner_remittance.recorded';`)).toBe("1");
      const csv = await ownerPage.request.get(exportPath(original.id));
      expect(csv.status()).toBe(200);
      const ownerCsvBytes = await csv.body();
      const ownerCsv = ownerCsvBytes.toString("utf8");
      expect(ownerCsv).toContain(`Integrity SHA-256,${original.sha256}`);
      expect(ownerCsv).toContain("Net owner position,550.00");
      expect(ownerCsv).toContain("Current owner payable,424.75");
      expect(ownerCsv).toContain(`${receipt.publicReference},${remittance.paidOn},125.25,${remittance.externalReference}`);
      await testInfo.attach("owner-settlement-proof.json", { contentType: "application/json", body: JSON.stringify({
        postgresVersion, statementDigest: original.sha256, statementNetMinor: 55000, externalRemittanceMinor: 12525,
        remainingOwnerPayableMinor: 42475, postings, ownerRemittances: 1, mailDeliveries: 0,
      }) });
      return { receipt, idempotencyKey, ownerCsvBytes };
    });

    await test.step("recover paid inventory authority without changing resident or owner history", async () => {
      const propertyPath = `/app/properties/${primaryProperty}`;
      const newUnitCode = `T25-recovered-${nonce}`;
      const unitCount = () => sql(`select count(*) from public.units where organization_id=${org}
        and property_id=${property} and unit_code=${quote(newUnitCode)};`);
      const remainingFinances = financialState();
      const rentSideEffects = () => read<unknown>(`select jsonb_build_object(
        'schedules',(select jsonb_agg(to_jsonb(s) order by s.id) from public.charge_schedules s where s.organization_id=${org}),
        'outbox',(select jsonb_agg(e.id order by e.id) from private.outbox_events e where e.organization_id=${org}
          and (e.event_type ~ '^(payment|rent|mandate|autopay)[.]' or e.event_type='notification.requested')),
        'notificationJobs',(select count(*) from private.notification_jobs where organization_id=${org}));`);
      const existingRent = rentSideEffects();
      async function verifyResidentHistory() {
        await residentPage.goto("/home");
        const balance = residentPage.getByText("Current balance", { exact: true }).locator("..");
        await expect(balance.getByText("$875.00", { exact: true })).toBeVisible();
        const paymentHistory = residentPage.getByRole("region", { name: "Recent payments", exact: true });
        const receiptLink = paymentHistory.locator(`a[href="${residentReceiptPath}"]`);
        await expect(receiptLink).toBeVisible();
        await receiptLink.click();
        await expect(residentPage).toHaveURL(residentReceiptPath);
        await expect(residentPage.getByRole("heading", { name: "Payment receipt", exact: true })).toBeVisible();
        await expect(residentPage.getByText(rentReference, { exact: true })).toBeVisible();
        expect(residentReceipt()).toEqual(originalResidentReceipt);
        expect(residentBalance()).toBe(87500);
      }
      async function verifyOwnerDistributionHistory(locale: "es-MX" | "en-US") {
        const spanish = locale === "es-MX";
        const language = spanish ? "?lang=es-MX" : "";
        const historyPath = `/owner/distributions${language}`;
        const title = spanish ? "Historial de distribuciones" : "Distribution history";
        await Promise.all([ownerPage.goto(`/owner${language}`), siblingOwnerPage.goto(historyPath)]);
        const entry = ownerPage.getByRole("link", { name: title, exact: true });
        await expect(entry).toHaveAttribute("href", historyPath);
        await entry.click();
        await expect(ownerPage).toHaveURL(historyPath);
        await expect(ownerPage.locator(`[lang="${locale}"]`).getByRole("heading", { name: title, exact: true })).toBeVisible();
        const distributions = ownerPage.getByRole("list", { name: spanish ? "Distribuciones registradas" : "Recorded distributions" });
        const receipt = distributions.getByRole("listitem").filter({ hasText: `${spanish ? "Recibo" : "Receipt"} ${settled.receipt.publicReference}` });
        await expect(receipt.getByText(`${spanish ? "Referencia externa" : "External reference"} ${remittance.externalReference}`, { exact: true })).toBeVisible();
        const amount = new Intl.NumberFormat(locale, { style: "currency", currency: remittance.currencyCode }).format(remittance.amountMinor / 100);
        await expect(receipt.getByText(amount, { exact: true })).toBeVisible();
        await expect(receipt.getByText(`${spanish ? "Importe" : "Amount"} · USD`, { exact: true })).toBeVisible();
        await expect(receipt.locator("time")).toHaveAttribute("datetime", remittance.paidOn);
        const statement = receipt.getByRole("link", { name: spanish ? "Ver estado de cuenta vinculado" : "View linked statement" });
        const statementPath = `/owner/statements/${original.id}${language}`;
        await expect(statement).toHaveAttribute("href", statementPath);
        await statement.click();
        await expect(ownerPage).toHaveURL(statementPath);
        await expect(ownerPage.locator(`article[lang="${locale}"]`).getByText(original.sha256, { exact: true })).toBeVisible();
        await expect(ownerPage.getByRole("link", { name: spanish ? "Descargar CSV con encabezados en inglés" : "Download CSV", exact: true }))
          .toHaveAttribute("href", exportPath(original.id));
        const exactExport = await ownerPage.request.get(exportPath(original.id));
        expect(exactExport.status()).toBe(200);
        expect(await exactExport.body()).toEqual(settled.ownerCsvBytes);
        await expect(siblingOwnerPage.getByText(spanish ? "No hay distribuciones registradas" : "No recorded distributions", { exact: true })).toBeVisible();
        await expect(siblingOwnerPage.getByText(remittance.externalReference, { exact: false })).toHaveCount(0);
        if (spanish) expect((await siblingOwnerPage.request.get(statementPath)).status()).toBe(404);
      }
      async function submitUnit() {
        await page.goto(propertyPath);
        await page.getByLabel("Unit code", { exact: true }).fill(newUnitCode);
        await page.getByRole("button", { name: "Add unit", exact: true }).click();
      }
      async function expectInventoryDenied() {
        await submitUnit();
        await expect(page.getByText(/Your workspace cannot add units on its current subscription/)).toBeVisible();
        expect(unitCount()).toBe("0");
      }
      await signIn(residentPage, resident.email, password, "/home");
      await verifyResidentHistory();
      await expectInventoryDenied();

      // These are synthetic service-role events against disposable PostgreSQL, without a Stripe HTTP request.
      const replacement = reserveBilling("replacement");
      expect(replacement.attemptId).not.toBe(attemptId);
      expect(replacement.customerId).toBe(customer.slice(1, -1));
      const replacementSubscription = quote(`sub_Settlement${nonce}Replacement`);
      applyBillingEvent("customer.subscription.created", "replacementIncomplete", replacementSubscription, "incomplete", false,
        quote(replacement.attemptId));
      expect(billingWorkspace()).toMatchObject({ status: "restricted", hasSubscription: true });
      expect(ownerRow()).toMatchObject({ settlementOnly: true, ownerPayableMinor: 42475 });
      await expectInventoryDenied();
      await verifyResidentHistory();
      await verifyOwnerDistributionHistory("es-MX");

      applyBillingEvent("invoice.paid", "replacementPaid", replacementSubscription, "active", true);
      expect(billingWorkspace()).toMatchObject({ status: "active", plan: "pro", hasSubscription: true });
      expect(ownerRow()).toMatchObject({ settlementOnly: false, ownerPayableMinor: 42475, latestStatement: { statementSnapshotId: original.id } });
      await submitUnit();
      await expect(page).toHaveURL((url) => url.pathname === propertyPath && url.searchParams.get("unit_created") === "1");
      await expect(page.getByText("Unit added", { exact: true })).toBeVisible();
      expect(unitCount()).toBe("1");
      await otherPropertyPage.goto(propertyPath);
      await expect(otherPropertyPage.getByText("This page could not be found.", { exact: true })).toBeVisible();
      await expect(otherPropertyPage.getByRole("heading", { name: "Handoff fixture primary", exact: true })).toHaveCount(0);
      await expect(otherPropertyPage.getByRole("button", { name: "Add unit", exact: true })).toHaveCount(0);
      expect(await otherPropertyPage.content()).not.toContain(newUnitCode);
      expect(command(successor, `get_operator_property_workspace(${org},${property},null,'current',null,25)`, "aal1")).toBeNull();
      await verifyResidentHistory();
      await verifyOwnerDistributionHistory("en-US");

      const remittanceReplay = await post(page, {}, settled.idempotencyKey);
      expect(remittanceReplay.status()).toBe(201);
      expect(await remittanceReplay.json()).toEqual(settled.receipt);
      const ownerExport = await ownerPage.request.get(exportPath(original.id));
      expect(ownerExport.status()).toBe(200);
      expect(await ownerExport.body()).toEqual(settled.ownerCsvBytes);
      expect((await siblingOwnerPage.request.get(exportPath(original.id))).status()).toBe(404);
      expect(statementBefore()).toEqual(snapshot);
      expect(financialState()).toEqual(remainingFinances);
      expect(rentSideEffects()).toEqual(existingRent);
      await testInfo.attach("billing-recovery-proof.json", { contentType: "application/json", body: JSON.stringify({
        originalStatementSha256: original.sha256, recoveredOwnerCsvSha256: digest(settled.ownerCsvBytes),
        residentReceiptSha256: digest(Buffer.from(JSON.stringify(originalResidentReceipt))), residentBalanceMinor: 87500,
        remainingOwnerPayableMinor: 42475, billingStates: ["canceled", "restricted", "active"], exactInventoryCreated: 1,
        ownerDistributionHistory: { restrictedAndActive: true, samePropertySiblingDenied: true, restrictedLocale: "es-MX", activeLocale: "en-US",
          sourceStatementSnapshotId: original.id, externalRemittanceId: settled.receipt.remittanceId, originalCsvBytesRetained: true,
          amountMinor: remittance.amountMinor, currencyCode: remittance.currencyCode, paidOn: remittance.paidOn },
        rentPaymentAttempts: remainingFinances.attempts, mailDeliveries: remainingFinances.mailDeliveries,
      }) });
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
