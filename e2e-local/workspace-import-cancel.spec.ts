import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const databaseUrl = process.env.CRECY_IMPORT_CANCEL_E2E_DB_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const origin = "http://127.0.0.1:3237";
const readinessPath = "/settings/organization-closure";

function nativeSql<T>(statement: string): T {
  if (new URL(apiOrigin).hostname !== "127.0.0.1" || new URL(databaseUrl).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Import cancellation qualification requires a disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", databaseUrl, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return JSON.parse(result.stdout.trim() || "null") as T;
}

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const encoded = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(encoded)) throw new Error("Invalid synthetic enrollment secret.");
  const key = Buffer.alloc(Math.floor(encoded.length * 5 / 8));
  let bits = 0;
  let pending = 0;
  let offset = 0;
  for (const char of encoded) {
    pending = (pending << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[offset++] = pending >>> bits;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const index = hmac[hmac.length - 1] & 0xf;
  return String((hmac.readUInt32BE(index) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

async function signIn(page: Page, email: string, password: string, path: string) {
  await page.goto(`/login?next=${encodeURIComponent(path)}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === path);
}

function liveImportCount(page: Page) {
  const openOperations = page.getByRole("heading", { name: "Open operations", exact: true }).locator("xpath=../..");
  return openOperations.locator("dt").filter({ hasText: "Unfinished import jobs" }).locator("xpath=following-sibling::dd");
}

test("an owner clears an unfinished import from closure readiness and retains the original evidence", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(origin);
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const nonce = randomUUID().slice(0, 12);
  const ownerEmail = `import-cancel-${nonce}@example.invalid`;
  const outsiderEmail = `import-cancel-outsider-${nonce}@example.invalid`;
  const password = `local-fixture-${randomUUID()}`;
  const title = `Retained import source ${nonce}`;
  const filename = "cancellation-fixture.csv";
  const csv = Buffer.from([
    "Property Name,Property Type,Address,Locality,Country Code,Time Zone,Unit Code",
    "Synthetic Cancellation Property,multifamily,120 Synthetic Lane,Richmond,US,America/New_York,A1",
    "",
  ].join("\n"));
  const checksum = createHash("sha256").update(csv).digest("hex");
  const admin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const [owner, outsider] = await Promise.all([ownerEmail, outsiderEmail].map(email =>
    admin.auth.admin.createUser({ email, password, email_confirm: true })));
  if (owner.error || outsider.error || !owner.data.user?.email_confirmed_at || !outsider.data.user?.email_confirmed_at) {
    throw new Error("Could not seed confirmed synthetic identities.");
  }
  const actorId = owner.data.user.id;
  // A separate selected workspace gives the other authenticated user no authority over the import.
  nativeSql(`begin; set local role service_role; select public.create_organization_as_actor(
    ${literal(outsider.data.user.id)},'Unrelated closure fixture',${literal(`import-other-${nonce}`)},'property_manager',
    'US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',
    ${literal(randomUUID())}); commit;`);

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const otherContext = await browser.newContext({ baseURL });
  const page = await context.newPage();
  let jobId = "", documentId = "", versionId = "", validationHash = "";
  const importPath = () => `/app/imports/${jobId}`;
  const sourcePath = () => `/api/v1/documents/${documentId}/download?versionId=${versionId}`;
  const snapshot = () => nativeSql<{
    status: string; organizationStatus: string; sourceVersion: string; sourceHash: string; validationHash: string;
    mapping: unknown; rows: unknown; cancellation: { canceledAt: string; ownerMatches: boolean; priorStatus: string } | null;
    cancellationAudits: number; cancellationEvents: number; committedBusinessRows: number;
  }>(`begin read only;
    select jsonb_build_object('status',j.status,'organizationStatus',o.status,'sourceVersion',v.id,'sourceHash',v.sha256_hex,
      'validationHash',j.validation_hash,'mapping',j.mapping,
      'rows',(select jsonb_agg(to_jsonb(r) order by r.row_number) from private.import_rows r where r.import_job_id=j.id),
      'cancellation',case when c.import_job_id is null then null else jsonb_build_object(
        'canceledAt',c.canceled_at,'ownerMatches',c.canceled_by=${literal(actorId)}::uuid,'priorStatus',c.prior_status) end,
      'cancellationAudits',(select count(*) from audit.audit_events a where a.resource_id=j.id and a.action_code='import.canceled'),
      'cancellationEvents',(select count(*) from private.outbox_events e where e.aggregate_id=j.id and e.event_type='import.canceled'),
      'committedBusinessRows',(select count(*) from public.properties p where p.organization_id=j.organization_id)
        +(select count(*) from public.units u where u.organization_id=j.organization_id)
        +(select count(*) from public.tenancies t where t.organization_id=j.organization_id)
        +(select count(*) from public.journal_transactions t where t.organization_id=j.organization_id))
    from public.import_jobs j join public.organizations o on o.id=j.organization_id
      join public.document_versions v on v.id=j.source_document_version_id
      left join private.import_job_cancellations c on c.import_job_id=j.id
    where j.id=${literal(jobId)}::uuid;
    commit;`);

  try {
    await test.step("upload and validate an ordinary import with its exact private source", async () => {
      await signIn(page, ownerEmail, password, "/onboarding/organization");
      await page.getByLabel("Workspace name").fill(`Import cancellation ${nonce}`);
      await page.getByLabel("Workspace identifier").fill(`import-cancel-${nonce}`);
      await page.locator('input[name="acceptedTerms"]').check();
      await page.getByRole("button", { name: "Create Crecy workspace" }).click();
      await expect(page).toHaveURL(/\/onboarding\/entity$/);
      await page.getByLabel("Legal name").fill("Synthetic Import Management Inc");
      await page.getByLabel("Display name").fill("Synthetic Import Management");
      await page.getByLabel("Accounting book name").fill("Fixture operating book");
      await expect(page.getByLabel("Functional currency")).toHaveValue("USD");
      await page.getByRole("button", { name: "Create entity and book" }).click();
      await expect(page).toHaveURL(/\/onboarding\/property$/);
      await page.getByRole("link", { name: "Import portfolio" }).click();
      await expect(page).toHaveURL(/\/app\/imports\/new$/);
      await page.getByLabel("Spreadsheet title", { exact: true }).fill(title);
      await page.getByLabel("CSV or Excel file", { exact: true }).setInputFiles({ name: filename, mimeType: "text/csv", buffer: csv });
      const finalized = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/documents/finalize");
      await page.getByRole("button", { name: "Upload spreadsheet securely", exact: true }).click();
      const upload = await finalized;
      expect(upload.ok()).toBe(true);
      ({ documentId, versionId } = await upload.json());
      const scanRun = `import-cancel-${nonce}`;
      const claimed = nativeSql<{ jobs: { documentVersionId: string; documentScanJobId: string }[] }>(
        `begin; set local role service_role; select public.claim_document_scan_jobs(1,${literal(scanRun)}); commit;`,
      );
      expect(claimed.jobs[0]?.documentVersionId).toBe(versionId);
      nativeSql(`begin; set local role service_role; select to_json(public.complete_document_scan_attempt(
        ${[claimed.jobs[0].documentScanJobId, scanRun, "clean", checksum, "connected_fixture", randomUUID()].map(literal).join(",")})); commit;`);
      await page.getByRole("button", { name: "Check for scanned spreadsheets", exact: true }).click();
      await page.locator("#source-document").selectOption({ label: `${title} — ${filename}` });
      await page.getByRole("button", { name: "Start import" }).click();
      await expect(page).toHaveURL(/\/app\/imports\/[0-9a-f-]{36}$/);
      jobId = new URL(page.url()).pathname.split("/").at(-1)!;
      await page.getByText("Optional mappings", { exact: true }).click();
      for (const [field, heading] of Object.entries({ propertyName: "Property Name", propertyType: "Property Type", addressLine1: "Address",
        locality: "Locality", countryCode: "Country Code", timeZone: "Time Zone", unitCode: "Unit Code" })) {
        await page.locator(`#mapping-${field}`).selectOption(heading);
      }
      const validated = page.waitForResponse(response => new URL(response.url()).pathname === `/api/v1/imports/${jobId}/validate`);
      await page.getByRole("button", { name: "Validate rows", exact: true }).click();
      const response = await validated;
      expect(response.ok()).toBe(true);
      const receipt = await response.json();
      expect(receipt.status).toBe("ready");
      validationHash = receipt.validationHash;
      await expect(page.getByText(validationHash, { exact: true })).toBeVisible();
    });

    await test.step("deny the unrelated workspace and require the owner's real second factor", async () => {
      const other = await otherContext.newPage();
      await signIn(other, outsiderEmail, password, importPath());
      await expect(other.getByText("Import not found", { exact: true })).toBeVisible();
      await expect(other.getByText(title, { exact: true })).toHaveCount(0);
      expect((await other.request.get(sourcePath())).status()).toBe(404);

      await page.goto(readinessPath);
      await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
      await expect(page.getByText("Unfinished import jobs", { exact: true })).toHaveCount(0);
      await page.goto(importPath());
      await expect(page.getByText("Cancel import", { exact: true })).toHaveCount(0);
      await page.getByRole("link", { name: "Verify to cancel import" }).click();
      await page.getByRole("button", { name: "Set up authenticator" }).click();
      await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
      const factor = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
      if (!factor) throw new Error("Synthetic factor missing.");
      await page.getByLabel("Six-digit code").fill(authenticatorCode(factor));
      await page.getByRole("button", { name: "Verify and continue" }).click();
      await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(page).toHaveURL((url) => url.pathname === importPath());
    });

    await test.step("resolve the live blocker while retaining the reviewed snapshot, original bytes, and durable receipt", async () => {
      const before = snapshot();
      expect(before).toMatchObject({ status: "ready", sourceVersion: versionId, sourceHash: checksum,
        validationHash, cancellation: null, cancellationAudits: 0, cancellationEvents: 0, committedBusinessRows: 0 });
      const sourceBefore = await page.request.get(sourcePath());
      expect(sourceBefore.ok()).toBe(true);
      expect(await sourceBefore.body()).toEqual(csv);
      await page.goto(readinessPath);
      await expect(liveImportCount(page)).toHaveText("1");
      await page.getByRole("button", { name: "Request closure review" }).click();
      await page.getByRole("button", { name: "Record current readiness" }).click();
      await expect(page.getByText("Readiness reviewed", { exact: false })).toBeVisible();
      await page.getByRole("link", { name: "Unfinished import jobs" }).click();
      await page.getByRole("link", { name: title }).click();
      await expect(page).toHaveURL((url) => url.pathname === importPath());
      await page.getByText("Cancel import", { exact: true }).click();
      await page.getByRole("checkbox", { name: "Cancel this pending job and retain its source and review history." }).check();
      await page.getByRole("button", { name: "Confirm import cancellation", exact: true }).click();
      await expect(page.getByText("Import canceled", { exact: true })).toBeVisible();
      const stored = snapshot();
      expect(stored).toEqual({ ...before, status: "canceled", cancellation: { canceledAt: expect.any(String),
        ownerMatches: true, priorStatus: "ready" }, cancellationAudits: 1, cancellationEvents: 1 });
      await page.reload();
      await expect(page.getByText("Import canceled", { exact: true })).toBeVisible();
      await expect(page.getByText(validationHash, { exact: true })).toBeVisible();
      expect(snapshot()).toEqual(stored);
      const sourceAfter = await page.request.get(sourcePath());
      expect(sourceAfter.ok()).toBe(true);
      expect(await sourceAfter.body()).toEqual(csv);

      await page.goto(readinessPath);
      await expect(liveImportCount(page)).toHaveText("0");
      await expect(page.getByRole("link", { name: "Unfinished import jobs" })).toHaveCount(0);
      await page.getByText("Saved readiness receipt", { exact: true }).click();
      const historicalCount = page.locator("details").filter({ hasText: "Saved readiness receipt" })
        .locator("dt").filter({ hasText: "Unfinished import jobs" }).locator("xpath=following-sibling::dd");
      await expect(historicalCount).toHaveText("1");
      const readback = {
        before: before.status, after: stored.status, workspaceStatus: stored.organizationStatus, sourceExact: stored.sourceHash === checksum,
        cancellation: stored.cancellation, auditCount: stored.cancellationAudits, eventCount: stored.cancellationEvents,
        liveCount: 0, savedCount: 1, committedBusinessRows: stored.committedBusinessRows,
      };
      const path = testInfo.outputPath("import-cancellation-readback.json");
      await writeFile(path, `${JSON.stringify(readback, null, 2)}\n`);
      await testInfo.attach("cancellation readback", { path, contentType: "application/json" });
      await page.screenshot({ path: testInfo.outputPath("390px-import-closure-readiness.png"), fullPage: true });
    });
  } finally {
    await Promise.all([context.close(), otherContext.close()]);
  }
});
