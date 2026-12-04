import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { prepareMaintenancePostgresFixture, quote } from "../scripts/maintenance-postgres-fixture.mjs";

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

function syntheticPdf(title: string) {
  let file = `%PDF-1.4\n% Synthetic ${title}\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(file);
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n `;
  });
  const xref = Buffer.byteLength(file);
  return Buffer.from(`${file}xref\n0 4\n0000000000 65535 f \n${offsets.join("\n")}\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const value = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(value)) throw new Error("Invalid synthetic enrollment secret format.");
  const key = Buffer.alloc(Math.floor(value.length * 5 / 8));
  let bits = 0;
  let pending = 0;
  let position = 0;
  for (const char of value) {
    pending = (pending << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[position++] = pending >>> bits;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  return String((hmac.readUInt32BE(hmac[hmac.length - 1] & 0xf) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

async function signIn(page: Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.goto(next);
}

test("historical owner settlement requires browser MFA and preserves the finalized statement", async ({ browser, baseURL }, testInfo) => {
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
  const { admin, predecessor, successor, ownerA, ownerB, owners, property, primaryProperty, separateProperty, episode, book,
    org, today, command } = prepareMaintenancePostgresFixture(localSql, databaseUrl, identities);
  const ownerId = owners[0].ownerEntityId;
  const organizationId = org.slice(1, -1);
  const ownerPath = `${listPath}/${ownerId}?propertyId=${primaryProperty}`;
  const exportPath = (id: string) => `/api/v1/owner-statements/${id}/export`;
  const remittance = { amountMinor: 12525, currencyCode: "USD", paidOn: today, externalReference: `SYNTHETIC-${nonce}` };
  expect(service<{ generatedCount: number }>(`generate_recurring_charges(${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],
    ${quote(`historical-settlement-rent-${nonce}`)})`).generatedCount).toBe(1);
  const [original, sibling] = owners.map(({ ownerEntityId }) => {
    const args = `${org},${book},${quote(ownerEntityId)},${property},${quote(today)},${quote(today)}`;
    const draft = command(admin, `get_owner_statement_draft(${args})`);
    expect(draft).toMatchObject({ netOwnerPositionMinor: 55000, incomeMinor: 55000, managementFeeMinor: 0 });
    const finalized = command(admin, `finalize_owner_statement(${args},${quote(draft.sha256Hex)},${quote(randomUUID())})`);
    return { id: finalized.statementSnapshotId as string, sha256: draft.sha256Hex as string };
  });
  expect(original.sha256).toMatch(/^[0-9a-f]{64}$/);

  async function storeEvidence(title: string, site: string) {
    const bytes = syntheticPdf(title);
    const sha256 = digest(bytes);
    const filename = title.toLowerCase().replaceAll(" ", "-") + ".pdf";
    const grant = command(admin, `create_document_upload_grant(${org},'property',${quote(site)},${quote(documentType)},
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

  const billingAccount = quote(`acct_Settlement${nonce}`);
  const subscription = quote(`sub_Settlement${nonce}`);
  const customer = quote(`cus_Settlement${nonce}`);
  const price = quote(`price_Settlement${nonce}`);
  const { attemptId } = service<{ attemptId: string }>(`prepare_platform_billing_checkout(${quote(admin.id)},'aal2',${org},
    ${billingAccount},'US','pro','month',${price})`);
  expect(service(`record_platform_billing_checkout(${quote(attemptId)},${billingAccount},${quote(`cs_test_Settlement${nonce}`)},false)`)).toBe(true);
  function applyBillingEvent(type: string, suffix: string, status: string, matchingAttempt: string) {
    const event = quote(`evt_Settlement${nonce}${suffix}`);
    const match = service<{ attemptId: string; generation: string }>(`claim_platform_billing_event(${billingAccount},${event},
      ${quote(type)},${subscription},${matchingAttempt})`);
    expect(service(`apply_platform_billing_event(${billingAccount},${event},${quote(match.attemptId)},${match.generation},
      ${subscription},${customer},${price},${quote(status)},true,now(),now()+interval '30 days',false)`)).toBe(true);
  }
  const ownerRow = () => command(admin, `get_operator_owner_statement_workspace(${org})`).owners
    .find((owner: { ownerEntityId: string }) => owner.ownerEntityId === ownerId);
  applyBillingEvent("invoice.paid", "paid", "active", quote(attemptId));
  expect(command(admin, `get_platform_billing_workspace(${org})`).status).toBe("active");
  expect(ownerRow().settlementOnly).toBe(false);
  applyBillingEvent("customer.subscription.deleted", "cancel", "canceled", "null");
  expect(command(admin, `get_platform_billing_workspace(${org})`).status).toBe("canceled");
  expect(ownerRow()).toMatchObject({ settlementOnly: true, ownerPayableMinor: 55000, latestStatement: { statementSnapshotId: original.id } });
  const statementBefore = () => read<unknown>(`select to_jsonb(s) from reporting.owner_statement_snapshots s where s.id=${quote(original.id)};`);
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
  expect(baseline).toMatchObject({ transactions: 3, entries: 6, remittances: 0, payments: 0, attempts: 0, connections: 0, mailDeliveries: 0 });
  const contexts = await Promise.all(Array.from({ length: 5 }, () => browser.newContext({ baseURL })));
  const [page, samePropertyPage, otherPropertyPage, ownerPage, siblingOwnerPage] = await Promise.all(contexts.map((context) => context.newPage()));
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
      await page.getByRole("button", { name: "Set up authenticator" }).click();
      await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
      const factor = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
      if (!factor) throw new Error("The synthetic enrollment secret was not rendered.");
      await page.getByLabel("Six-digit code").fill(authenticatorCode(factor));
      await page.getByRole("button", { name: "Verify and continue" }).click();
      await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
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

    await test.step("record and replay one exact external remittance with a balanced journal", async () => {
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
      expect(await csv.text()).toContain(`Integrity SHA-256,${original.sha256}`);
      expect(await csv.text()).toContain("Net owner position,550.00");
      expect(await csv.text()).toContain("Current owner payable,424.75");
      expect(await csv.text()).toContain(`${receipt.publicReference},${remittance.paidOn},125.25,${remittance.externalReference}`);
      await testInfo.attach("owner-settlement-proof.json", { contentType: "application/json", body: JSON.stringify({
        postgresVersion, statementDigest: original.sha256, statementNetMinor: 55000, externalRemittanceMinor: 12525,
        remainingOwnerPayableMinor: 42475, postings, ownerRemittances: 1, mailDeliveries: 0,
      }) });
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
