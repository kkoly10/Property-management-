import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";

const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const databaseUrl = process.env.CRECY_ASSISTED_STAGE_E2E_DB_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

function nativeSql<T>(statement: string): T {
  if (new URL(apiOrigin).hostname !== "127.0.0.1" || new URL(databaseUrl).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Assisted import qualification requires its disposable loopback stack.");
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

test("an assisted workspace owner holds and approves the exact clean import before an independent commit", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const nonce = randomUUID().slice(0, 12);
  const email = `assisted-stage-${nonce}@example.invalid`;
  const password = `local-fixture-${randomUUID()}`;
  const assessment = randomUUID();
  const slug = `assisted-stage-${nonce}`;
  const sourceTitle = `Assisted source ${nonce}`;
  const filename = "assisted-portfolio.csv";
  const csv = Buffer.from([
    "Property,Type,Address,City,State,Postal,Country,TZ,Unit,Replacement unit",
    "Synthetic Assisted Portfolio,multifamily,120 Synthetic Lane,Richmond,VA,23220,US,America/New_York,A1,B1",
    "Synthetic Assisted Portfolio,multifamily,120 Synthetic Lane,Richmond,VA,23220,US,America/New_York,A2,B2",
    "",
  ].join("\n"));
  const checksum = createHash("sha256").update(csv).digest("hex");
  const admin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const seeded = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (seeded.error || !seeded.data.user?.email_confirmed_at) throw new Error("Could not seed confirmed synthetic identity.");
  const actor = seeded.data.user.id;
  // The platform's handoff is a prerequisite. The owner still has to link it in the browser.
  nativeSql(`insert into private.enterprise_assessments(id,operation_key,request_hash,company_name,contact_name,contact_email,regions,
    unit_range,property_range,current_system,needs,status,accepted_at,validation_handoff_at)
    values(${literal(assessment)},gen_random_uuid(),'synthetic browser handoff','Synthetic assisted company','Synthetic operator',${literal(email)},
      array['US'],'500_to_999','10_to_49','property_software',array['migration'],'validation_handoff',now(),now());`);

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const page = await context.newPage();
  const importTab = await context.newPage();
  let jobId = "";
  let versionId = "";
  let validationHash = "";
  let priorHash = "";
  const importPath = () => `/app/imports/${jobId}`;
  const assistedPath = () => `/settings/assisted-implementation?importJob=${jobId}`;
  const snapshot = () => nativeSql<{ jobStatus: string; properties: number; stageStates: string[] }>(`
    begin read only;
    select jsonb_build_object('jobStatus',j.status,'properties',(select count(*) from public.properties p where p.organization_id=j.organization_id),
      'stageStates',coalesce((select jsonb_agg(s.state order by s.version) from private.assisted_import_stage_actions s
        where s.organization_id=j.organization_id and s.import_job_id=j.id),'[]'::jsonb))
    from public.import_jobs j where j.id=${literal(jobId)}::uuid;
    commit;
  `);

  async function submitStage(target: Page, name: string) {
    const button = target.getByRole("button", { name, exact: true });
    await target.locator("form").filter({ has: button }).getByRole("checkbox").check();
    await button.click();
  }

  async function validate(target: Page, label: "Validate rows" | "Validate again") {
    const completed = target.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/imports/${jobId}/validate`);
    await target.getByRole("button", { name: label, exact: true }).click();
    const response = await completed;
    expect(response.ok()).toBe(true);
    const result = await response.json();
    expect(result.status).toBe("ready");
    expect(result.validationHash).toMatch(/^[0-9a-f]{64}$/);
    await expect(target.getByText(result.validationHash, { exact: true })).toBeVisible();
    return result.validationHash as string;
  }

  try {
    await test.step("create the professional workspace and book through the connected operator setup", async () => {
      await page.goto(`/login?next=${encodeURIComponent("/onboarding/organization")}`);
      await page.getByLabel("Work email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page).toHaveURL(/\/onboarding\/organization$/);
      await page.getByLabel("Workspace name").fill(`Assisted portfolio ${nonce}`);
      await page.getByLabel("Workspace identifier").fill(slug);
      await page.locator('input[name="acceptedTerms"]').check();
      await page.getByRole("button", { name: "Create Crecy workspace" }).click();
      await expect(page).toHaveURL(/\/onboarding\/entity$/);
      await page.getByLabel("Legal name").fill("Synthetic Assisted Management Inc");
      await page.getByLabel("Display name").fill("Synthetic Assisted Management");
      await page.getByLabel("Accounting book name").fill("Virginia operating book");
      await expect(page.getByLabel("Functional currency")).toHaveValue("USD");
      await page.getByRole("button", { name: "Create entity and book" }).click();
      await expect(page).toHaveURL(/\/onboarding\/property$/);
    });

    await test.step("upload the source to native private Storage and admit only the exact scanned version", async () => {
      await page.getByRole("link", { name: "Import portfolio" }).click();
      await page.getByRole("link", { name: "Upload a portfolio CSV or Excel file" }).click();
      await page.locator("#document-title").fill(sourceTitle);
      await page.locator("#document-type").selectOption("portfolio_import");
      await page.locator("#document-file").setInputFiles({ name: filename, mimeType: "text/csv", buffer: csv });
      const finalized = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
      await page.getByRole("button", { name: "Upload securely" }).click();
      const upload = await finalized;
      expect(upload.ok()).toBe(true);
      const document = await upload.json();
      versionId = document.versionId;
      expect(versionId).toMatch(/^[0-9a-f-]{36}$/);
      await expect(page.getByText(/The document is quarantined/)).toBeVisible();
      await page.goto("/app/imports/new");
      await expect(page.getByText("No scanned spreadsheet is ready")).toBeVisible();
      const run = `assisted-stage-${nonce}`;
      const claimed = nativeSql<{ jobs: { documentVersionId: string; documentScanJobId: string }[] }>(
        `begin; set local role service_role; select public.claim_document_scan_jobs(1,${literal(run)}); commit;`,
      );
      const scan = claimed.jobs.find((item) => item.documentVersionId === versionId);
      expect(scan, "The worker must claim the exact uploaded version").toBeDefined();
      // Settle through the worker command with a deterministic local verdict, without a scanner provider.
      nativeSql(`begin; set local role service_role; select to_json(public.complete_document_scan_attempt(
        ${[scan!.documentScanJobId, run, "clean", checksum, "connected_fixture", randomUUID()].map(literal).join(",")})); commit;`);
      const original = await page.request.get(`/api/v1/documents/${document.documentId}/download?versionId=${versionId}`);
      expect(original.ok()).toBe(true);
      expect(await original.body()).toEqual(csv);
      await page.reload();
      await page.locator("#source-document").selectOption({ label: `${sourceTitle} — ${filename}` });
      await page.getByRole("button", { name: "Start import" }).click();
      await expect(page).toHaveURL(/\/app\/imports\/[0-9a-f-]{36}$/);
      jobId = new URL(page.url()).pathname.split("/").at(-1)!;
      await page.getByText("Optional mappings", { exact: true }).click();
      for (const [field, heading] of Object.entries({ propertyName: "Property", propertyType: "Type", addressLine1: "Address",
        locality: "City", subdivisionCode: "State", postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit" })) {
        await page.locator(`#mapping-${field}`).selectOption(heading);
      }
      priorHash = await validate(page, "Validate rows");
      expect(snapshot()).toMatchObject({ jobStatus: "ready", properties: 0, stageStates: [] });
    });

    await test.step("link the handed-off case at native AAL2 and hold exact validation without committing", async () => {
      await page.getByRole("link", { name: "Review for assisted implementation" }).click();
      await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === assistedPath());
      await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Link assessment to workspace" })).toHaveCount(0);
      await page.getByRole("link", { name: "Continue to security check" }).click();
      await page.getByRole("button", { name: "Set up authenticator" }).click();
      await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
      const factor = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
      if (!factor) throw new Error("The local MFA enrollment secret was missing.");
      await page.getByLabel("Six-digit code").fill(authenticatorCode(factor));
      await page.getByRole("button", { name: "Verify and continue" }).click();
      await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByLabel("Assessment reference").fill(assessment);
      await page.getByRole("button", { name: "Link assessment to workspace" }).click();
      await page.getByRole("button", { name: "Record exact validation" }).click();
      await expect(page.getByText(checksum, { exact: true })).toBeVisible();
      await submitStage(page, "Hold for owner review");
      await expect(page.getByText("Waiting for owner approval", { exact: true })).toBeVisible();
      expect(snapshot()).toMatchObject({ jobStatus: "ready", properties: 0, stageStates: ["held"] });
      await page.screenshot({ path: testInfo.outputPath("390px-assisted-import-held.png"), fullPage: true });

      await importTab.goto(importPath());
      const rejected = importTab.waitForResponse((response) => new URL(response.url()).pathname === `${importPath().replace("/app", "/api/v1")}/commit`);
      await importTab.getByRole("button", { name: "Commit atomically" }).click();
      expect((await rejected).status()).toBe(409);
      await expect(importTab.getByText(/A current workspace owner approval is required/)).toBeVisible();
    });

    await test.step("reject stale approval after revalidation, then hold and approve the new proof", async () => {
      await importTab.getByText("Optional mappings", { exact: true }).click();
      await importTab.locator("#mapping-unitCode").selectOption("Replacement unit");
      validationHash = await validate(importTab, "Validate again");
      expect(validationHash).not.toBe(priorHash);
      await submitStage(page, "Approve for import commit");
      await expect(page.getByText("The recorded validation or source changed. Review the current import before trying again.", { exact: true })).toBeVisible();
      expect(snapshot()).toMatchObject({ jobStatus: "ready", properties: 0, stageStates: ["held"] });

      await page.goto(assistedPath());
      await page.getByRole("button", { name: "Record exact validation" }).click();
      await expect(page.getByText(validationHash, { exact: true })).toBeVisible();
      await submitStage(page, "Hold for owner review");
      await expect(page.getByText("Waiting for owner approval", { exact: true })).toBeVisible();
      await submitStage(page, "Approve for import commit");
      await expect(page.getByText("Owner approved this exact import", { exact: true })).toBeVisible();
      expect(snapshot()).toMatchObject({ jobStatus: "ready", properties: 0, stageStates: ["held", "held", "approved"] });
      await page.screenshot({ path: testInfo.outputPath("390px-assisted-import-approved.png"), fullPage: true });
    });

    await test.step("commit the approved import separately and reuse its committed receipt", async () => {
      await page.getByRole("link", { name: "View this import and its row preview" }).click();
      const endpoint = `/api/v1/imports/${jobId}/commit`;
      const committed = page.waitForResponse((response) => new URL(response.url()).pathname === endpoint);
      await page.getByRole("button", { name: "Commit atomically" }).click();
      const response = await committed;
      expect(response.ok()).toBe(true);
      const receipt = await response.json();
      expect(receipt).toMatchObject({ status: "completed", committed: { properties: 1, units: 2 } });
      await expect(page.getByText("The entire batch committed successfully.")).toBeVisible();
      const replay = await page.request.post(endpoint, { data: { expectedValidationHash: validationHash } });
      expect(replay.ok()).toBe(true);
      expect(await replay.json()).toEqual(receipt);

      const evidence = nativeSql<Record<string, unknown>>(`
        begin read only;
        select jsonb_build_object('importStatus',j.status,'exactSource',j.source_document_version_id=${literal(versionId)}::uuid,
          'stageStates',(select jsonb_agg(s.state order by s.version) from private.assisted_import_stage_actions s where s.import_job_id=j.id),
          'approvalMatchesActorAndProof',s.recorded_by=${literal(actor)}::uuid and s.proof->>'validationHash'=j.validation_hash
            and s.proof->>'sourceSha256'=${literal(checksum)} and s.proof->>'sourceVersionId'=j.source_document_version_id::text
            and s.proof->>'assessmentId'=${literal(assessment)} and s.proof->>'organizationId'=j.organization_id::text
            and (s.proof->>'revision')::int=2,
          'units',(select jsonb_agg(u.unit_code order by u.unit_code) from public.units u where u.organization_id=j.organization_id),
          'properties',(select count(*) from public.properties p where p.organization_id=j.organization_id),
          'importCommits',(select count(*) from audit.audit_events a where a.organization_id=j.organization_id and a.action_code='import.committed'),
          'tenancies',(select count(*) from public.tenancies t where t.organization_id=j.organization_id),
          'journals',(select count(*) from public.journal_transactions t where t.organization_id=j.organization_id),
          'invitations',(select count(*) from public.invitations i where i.organization_id=j.organization_id),
          'notificationJobs',(select count(*) from private.notification_jobs n where n.organization_id=j.organization_id))
        from public.import_jobs j join private.assisted_import_stage_actions s on s.import_job_id=j.id and s.state='approved'
        where j.id=${literal(jobId)}::uuid;
        commit;
      `);
      expect(evidence).toMatchObject({ importStatus: "completed", exactSource: true, stageStates: ["held", "held", "approved"],
        approvalMatchesActorAndProof: true, units: ["B1", "B2"], properties: 1, importCommits: 1,
        tenancies: 0, journals: 0, invitations: 0, notificationJobs: 0 });
      const path = testInfo.outputPath("assisted-import-db-readback.json");
      await writeFile(path, `${JSON.stringify(evidence, null, 2)}\n`);
      await testInfo.attach("native assisted import readback", { path, contentType: "application/json" });
    });
  } finally {
    await context.close();
  }
});
