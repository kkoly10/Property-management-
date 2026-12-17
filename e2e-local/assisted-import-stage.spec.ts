import { expect, test, type Locator, type Page } from "@playwright/test";
import { submittedNextActionFields } from "./submitted-next-action-form";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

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
      await expect(page).toHaveURL(/\/app\/imports\/new$/);
      await page.getByLabel("Spreadsheet title", { exact: true }).fill(sourceTitle);
      await page.getByLabel("CSV or Excel file", { exact: true }).setInputFiles({ name: filename, mimeType: "text/csv", buffer: csv });
      const finalized = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
      await page.getByRole("button", { name: "Upload spreadsheet securely", exact: true }).click();
      const upload = await finalized;
      expect(upload.ok()).toBe(true);
      const document = await upload.json();
      versionId = document.versionId;
      expect(versionId).toMatch(/^[0-9a-f-]{36}$/);
      await expect(page.getByText(/The spreadsheet stays in quarantine/)).toBeVisible();
      const recheck = page.getByRole("button", { name: "Check for scanned spreadsheets", exact: true });
      await recheck.click();
      await expect(page.getByText("Spreadsheet received", { exact: true })).toHaveCount(0);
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
      await recheck.click();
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

    await test.step("review row errors and correct the mapping against the original source before staging", async () => {
      const country = page.locator("#mapping-countryCode");
      const commit = page.getByRole("button", { name: "Commit atomically", exact: true });
      await country.selectOption("TZ");
      await expect(commit).toBeDisabled();
      await expect(page.getByText(priorHash, { exact: true })).toBeVisible();
      const validating = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/imports/${jobId}/validate`);
      await page.getByRole("button", { name: "Validate again", exact: true }).click();
      const invalid = await validating;
      expect(invalid.status()).toBe(200);
      expect(await invalid.json()).toMatchObject({ status: "mapping", totals: { errors: 2 } });
      const errors = page.getByRole("link", { name: "Error CSV", exact: true });
      await expect(errors).toHaveAttribute("href", `/api/v1/imports/${jobId}/errors`);
      const report = await page.request.get(`/api/v1/imports/${jobId}/errors`);
      expect(report.ok()).toBe(true);
      expect(await report.text()).toContain('"1","countryCode","INVALID_COUNTRY"');
      await expect(commit).toBeDisabled();
      expect(snapshot()).toMatchObject({ jobStatus: "mapping", properties: 0, stageStates: [] });
      await country.selectOption("Country");
      expect(await validate(page, "Validate rows")).toBe(priorHash);
      await expect(errors).toHaveCount(0);
      await expect(commit).toBeEnabled();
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
      const hold = page.getByRole("button", { name: "Hold for owner review", exact: true });
      const holdForm = page.locator("form").filter({ has: hold });
      await holdForm.getByRole("checkbox").check();
      const submitted = await holdForm.evaluate((form) => Object.fromEntries(new FormData(form as HTMLFormElement)));
      expect(submitted).toMatchObject({ expectedActorId: actor, assessmentId: assessment, importJobId: jobId,
        state: "held", version: "0", confirmed: "on", operationKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
        proofHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      const readHold = () => nativeSql<Record<string, unknown>[]>(`begin read only;
        select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'organizationId',s.organization_id,'state',s.state,
          'version',s.version,'recordedAt',s.recorded_at,'recordedBy',s.recorded_by,'assessmentId',s.assessment_id,'operationKey',s.operation_key,
          'proofHash',s.proof_hash,'validationHash',s.proof->>'validationHash','sourceVersionId',s.proof->>'sourceVersionId',
          'sourceSha256',s.proof->>'sourceSha256',
          'auditCount',(select count(*) from audit.audit_events a where a.organization_id=s.organization_id
            and a.action_code='assisted_implementation.import_stage_recorded' and a.correlation_id=s.operation_key
            and a.after_data->>'actionId'=s.id::text),
          'outboxCount',(select count(*) from private.outbox_events e where e.organization_id=s.organization_id
            and e.event_type='assisted_implementation.import_stage_recorded' and e.correlation_id=s.operation_key
            and e.payload->>'actionId'=s.id::text)) order by s.version),'[]'::jsonb)
        from private.assisted_import_stage_actions s where s.import_job_id=${literal(jobId)}::uuid;
        commit;`);
      const exactUrl = new URL(assistedPath(), localOnboardingOrigin).href;
      const matchesHoldPage = (url: URL) => url.href === exactUrl;
      const attempts: { action: string; fields: Record<string, string> }[] = [];
      let heldBeforeLoss: ReturnType<typeof readHold> | undefined;
      await page.route(matchesHoldPage, async (route) => {
        const request = route.request();
        const action = request.headers()["next-action"];
        if (request.method() !== "POST" || !action) return route.continue();
        const fields = await submittedNextActionFields(request);
        expect(fields).toEqual(submitted);
        attempts.push({ action, fields });
        const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(upstream.status()).toBe(200);
        expect(upstream.headers()["x-action-redirect"]).toBeUndefined();
        if (attempts.length === 1) {
          heldBeforeLoss = readHold();
          expect(heldBeforeLoss).toEqual([expect.objectContaining({ organizationId: submitted.organizationId, state: "held",
            id: expect.stringMatching(/^[0-9a-f-]{36}$/), version: 1, recordedAt: expect.any(String),
            recordedBy: actor, assessmentId: assessment, operationKey: submitted.operationKey,
            proofHash: submitted.proofHash, validationHash: priorHash, sourceVersionId: versionId, sourceSha256: checksum,
            auditCount: 1, outboxCount: 1 })]);
          await route.abort("connectionreset");
        } else {
          await route.fulfill({ response: upstream });
        }
      });
      try {
        await hold.click();
        await expect(page.getByRole("alert").filter({ hasText: "We couldn’t confirm the import stage." })).toBeVisible();
        await expect(holdForm.getByRole("checkbox")).toBeDisabled();
        const retry = page.getByRole("button", { name: "Retry the same hold", exact: true });
        await expect(retry).toBeFocused();
        await retry.click();
        await expect(page.getByText("Waiting for owner approval", { exact: true })).toBeVisible();
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toEqual(attempts[0]);
        expect(readHold()).toEqual(heldBeforeLoss);
        await testInfo.attach("exact hold retained after the browser response was lost", {
          body: JSON.stringify({ submitted, heldBeforeLoss, identicalRetry: true }, null, 2), contentType: "application/json",
        });
      } finally {
        await page.unroute(matchesHoldPage);
      }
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
      await expect(importTab.getByRole("button", { name: "Commit atomically", exact: true })).toBeDisabled();
      await expect(importTab.getByText(priorHash, { exact: true })).toBeVisible();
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
      const commit = page.getByRole("button", { name: "Commit atomically", exact: true });
      const property = page.locator("#mapping-propertyName");
      await expect(commit).toBeEnabled();
      await property.selectOption("");
      await expect(commit).toBeDisabled();
      await expect(page.getByText(validationHash, { exact: true })).toBeVisible();
      expect(snapshot()).toMatchObject({ jobStatus: "ready", properties: 0, stageStates: ["held", "held", "approved"] });
      await property.selectOption("Property");
      await expect(commit).toBeEnabled();
      const committed = page.waitForResponse((response) => new URL(response.url()).pathname === endpoint);
      await commit.click();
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
      await writeFile(path, `${JSON.stringify({ ...evidence, invalidMappingExportedAndCorrected: true, unvalidatedCommitDisabled: true }, null, 2)}\n`);
      await testInfo.attach("native assisted import readback", { path, contentType: "application/json" });
    });
  } finally {
    await context.close();
  }
});

test("an owner verifies the exact source and opening posting while reviewing a held property's tenancies", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const [organization, entity, book, assessment] = Array.from({ length: 4 }, () => randomUUID());
  const nonce = organization.slice(0, 12);
  const email = `assisted-recovery-${nonce}@example.invalid`;
  const password = `local-fixture-${randomUUID()}`;
  const owner = await createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } })
    .auth.admin.createUser({ email, password, email_confirm: true });
  if (owner.error || !owner.data.user?.email_confirmed_at) throw new Error("Could not seed the confirmed recovery owner.");
  const actor = literal(owner.data.user.id);
  const org = literal(organization), assessmentId = literal(assessment);
  const claims = literal(JSON.stringify({ sub: owner.data.user.id, aal: "aal2", role: "authenticated" }));
  const asOwner = <T,>(command: string) => nativeSql<T>(`begin; set local role authenticated;
    set local request.jwt.claims=${claims};
    select public.${command}; commit;`);
  const json = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;
  nativeSql(`insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
    values(${org},'Assisted recovery fixture',${literal("assisted-recovery-" + nonce)},'US','en-US','UTC','property_manager',${actor});
    insert into public.organization_memberships(organization_id,user_id,role_code,status) values(${org},${actor},'org_owner','active');
    insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status) values(${org},'growth','US','active');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
      values(${literal(entity)},${org},'Synthetic recovery entity','Synthetic recovery entity','US','company','active',${actor});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${literal(book)},${org},${literal(entity)},'Synthetic opening book','USD');
    insert into private.enterprise_assessments(id,operation_key,request_hash,company_name,contact_name,contact_email,regions,
      unit_range,property_range,current_system,needs,status,accepted_at,validation_handoff_at)
      values(${assessmentId},gen_random_uuid(),'synthetic recovery','Synthetic company','Synthetic contact',${literal(email)},
        array['US'],'500_to_999','10_to_49','property_software',array['migration'],'validation_handoff',now(),now());`);
  const start = nativeSql<string>("select to_json(current_date + 10);");
  const row = { Property: "Held recovery property", Type: "multifamily", Address: "590 Synthetic Avenue", City: "Richmond", State: "VA",
    Postal: "23220", Country: "US", TZ: "America/New_York", Unit: "1A", First: "Synthetic", Last: "Resident",
    Start: start, Rent: "135000", Freq: "monthly", Currency: "USD", Opening: "90000" };
  const additional = Array.from({ length: 24 }, (_, index) => ({
    ...row, Property: "Extra recovery property", Address: `${620 + index} Synthetic Avenue`,
    Unit: `Z${String(index + 1).padStart(2, "0")}`, Opening: "0",
  }));
  const rows = [row, { ...row, Unit: "2B", First: "Second", Opening: "0" },
    { ...row, Property: "Early separate recovery property", Address: "591 Synthetic Avenue", Unit: "9C", Opening: "0" }, ...additional];
  const csv = Buffer.from([Object.keys(row).join(","), ...rows.map((record) => Object.values(record).join(",")), ""].join("\n"));
  const sourceSha256 = createHash("sha256").update(csv).digest("hex");
  const mapping = { propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City", subdivisionCode: "State",
    postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit", primaryFirstName: "First", primaryLastName: "Last",
    leaseStartDate: "Start", rentAmountMinor: "Rent", rentFrequency: "Freq", currencyCode: "Currency", openingBalanceMinor: "Opening" };
  const finalize = async (buttonName: "Upload spreadsheet securely" | "Upload securely") => {
    const finalized = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
    await page.getByRole("button", { name: buttonName, exact: true }).click();
    const upload = await finalized;
    expect(upload.ok()).toBe(true);
    return await upload.json() as { documentId: string; versionId: string };
  };
  const settleLocalScan = (version: string, checksum: string) => {
    const scanRun = `assisted-recovery-${nonce}-${version}`;
    expect(nativeSql<string[]>(`select coalesce(jsonb_agg(document_version_id),'[]'::jsonb)
      from private.document_scan_jobs where status='queued' and available_at<=now();`)).toEqual([version]);
    const claimed = nativeSql<{ jobs: { documentVersionId: string; documentScanJobId: string }[] }>(`
      begin; set local role service_role; select public.claim_document_scan_jobs(1,${literal(scanRun)}); commit;`);
    const scan = claimed.jobs.find((item) => item.documentVersionId === version);
    expect(scan, "The local worker must claim the exact uploaded version").toBeDefined();
    nativeSql(`begin; set local role service_role; select public.complete_document_scan_attempt(
      ${[scan!.documentScanJobId, scanRun, "clean", checksum, "connected_fixture", randomUUID()].map(literal).join(",")}); commit;`);
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/login?next=${encodeURIComponent("/app/imports/new")}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/imports\/new$/);
  await page.getByLabel("Spreadsheet title", { exact: true }).fill("Original recovery portfolio");
  await page.getByLabel("CSV or Excel file", { exact: true }).setInputFiles({ name: "recovery-source.csv", mimeType: "text/csv", buffer: csv });
  const { documentId, versionId } = await finalize("Upload spreadsheet securely");
  settleLocalScan(versionId, sourceSha256);

  asOwner(`claim_assisted_workspace(${org},${assessmentId},${literal(randomUUID())})`);
  const { importJobId } = asOwner<{ importJobId: string }>(`create_import_job(${org},'combined',${literal(documentId)},${literal(versionId)},
    ${json(Object.keys(row))},${json(rows)},${literal(randomUUID())})`);
  const job = literal(importJobId);
  const validated = asOwner<{ status: string; validationHash: string }>(`validate_combined_import(${job},${json(mapping)},
    ${json({ dedupeMode: "strict", dateLocale: "en-US" })})`);
  expect(validated.status).toBe("ready");
  const validationHash = literal(validated.validationHash);
  const { receiptId } = asOwner<{ receiptId: string }>(`record_assisted_import_validation(${org},${assessmentId},0,${job},${validationHash},${literal(randomUUID())})`);
  await test.step("keep the approved validation available when the plan blocks the exact browser commit", async () => {
    const readStage = () => asOwner<{
      importStatus: string;
      proof: { proofHash: string; validationReceiptId: string; validationHash: string; sourceVersionId: string; sourceSha256: string };
      latest: { actionId: string; state: string; current: boolean } | null;
    }>(`get_assisted_import_stage(${org},${job})`);
    const { proof: awaitingApproval } = readStage();
    for (const [version, state] of ["held", "approved"].entries()) {
      asOwner(`record_assisted_import_stage(${org},${assessmentId},${job},${version},${literal(awaitingApproval.proofHash)},
        ${literal(state)},true,${literal(randomUUID())})`);
    }
    const approved = readStage();
    expect(approved).toMatchObject({ importStatus: "ready", latest: { state: "approved", current: true },
      proof: { validationReceiptId: receiptId, validationHash: validated.validationHash, sourceVersionId: versionId, sourceSha256 } });
    const commitPath = `/api/v1/imports/${importJobId}/commit`;
    await page.goto(`/app/imports/${importJobId}?lang=es-MX`);
    const commit = page.getByRole("button", { name: "Guarda todo el lote", exact: true });
    const submit = async () => {
      const pending = page.waitForResponse((response) => new URL(response.url()).pathname === commitPath && response.request().method() === "POST");
      await commit.click();
      const response = await pending;
      expect(response.request().postDataJSON()).toEqual({ expectedValidationHash: validated.validationHash });
      return response;
    };
    const setLocalPlanStatus = (from: "active" | "restricted", to: "active" | "restricted") => nativeSql<string>(`
      with changed as (update public.organization_subscriptions set status=${literal(to)}
        where organization_id=${org} and plan_code='growth' and status=${literal(from)} returning status)
      select to_json(status) from changed;`);
    const commitCounts = () => nativeSql<number[]>(`select jsonb_build_array(
      (select count(*) from public.properties where organization_id=${org}),
      (select count(*) from public.tenancies where organization_id=${org}),
      (select count(*) from public.journal_transactions where organization_id=${org}),
      (select count(*) from audit.audit_events where organization_id=${org} and resource_id=${job}
        and action_code in ('import.committed','import.failed')));`);

    expect(commitCounts()).toEqual([0, 0, 0, 0]);
    expect(setLocalPlanStatus("active", "restricted")).toBe("restricted");
    try {
      const blocked = await submit();
      expect(blocked.status()).toBe(402);
      expect(await blocked.json()).toEqual({ error: "A current plan with full import is required. The validation receipt is still available." });
      await expect(page.getByText("Necesitas un plan vigente que incluya la importación completa. El comprobante de validación sigue disponible.")).toBeVisible();
      await expect(page.getByText(validated.validationHash, { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Descarga la versión original", exact: true }))
        .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
      expect(readStage()).toEqual(approved);
      expect(commitCounts()).toEqual([0, 0, 0, 0]);
    } finally {
      expect(setLocalPlanStatus("restricted", "active")).toBe("active");
    }

    const retried = await submit();
    expect(retried.ok()).toBe(true);
    const committed = await retried.json();
    expect(committed).toMatchObject({ status: "completed", committed: { properties: 2 + additional.length, tenancies: rows.length, openingBalances: 1 } });
    await expect(page.getByText("Importación completada", { exact: true })).toBeVisible();
    expect(commitCounts()).toEqual([2 + additional.length, rows.length, 1, 1]);
    await testInfo.attach("retained assisted approval across plan denial", {
      body: JSON.stringify({ importJobId, approved, blockedStatus: 402, exactRetry: committed }, null, 2),
      contentType: "application/json",
    });
  });
  const proof = nativeSql<{ proofHash: string; reportDocumentId: string }>(`select private.assisted_cutover_proof(${org},${assessmentId});`);
  const readLedger = () => nativeSql<{ id: string; tenancy: string; source: string; account: string; debit: number; credit: number }[]>(`
    select jsonb_agg(jsonb_build_object('id',e.id,'tenancy',e.tenancy_id,'source',j.source_id,
      'account',a.account_code,'debit',e.debit_minor,'credit',e.credit_minor) order by a.account_code)
      from public.journal_transactions j join public.journal_entries e on e.organization_id=j.organization_id and e.journal_transaction_id=j.id
      join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
      where j.organization_id=${org} and j.transaction_type='opening_balance' and j.metadata->>'importJobId'=${job};`);
  const originalLedger = readLedger();
  const tenancy = originalLedger[0].tenancy;
  expect(originalLedger).toMatchObject([
    { tenancy, source: tenancy, account: "1100", debit: 90000, credit: 0 },
    { tenancy, source: tenancy, account: "3900", debit: 0, credit: 90000 },
  ]);
  const cohorts = nativeSql<{ propertyId: string; unitCode: string; tenancyId: string }[]>(`
    select jsonb_agg(jsonb_build_object('tenancyId',t.id,'propertyId',t.property_id,'unitCode',u.unit_code) order by u.unit_code)
    from public.tenancies t join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id where t.organization_id=${org};`);
  const [first, second, separate] = cohorts;
  expect(first).toMatchObject({ tenancyId: tenancy, unitCode: "1A" });
  const assistedPath = "/settings/assisted-implementation";
  const recoveryPath = `${assistedPath}?possessionProperty=${first.propertyId}`;
  const exactRecoveryPath = `${recoveryPath}&importJob=${importJobId}#scheduled-possession`;
  const continuedRecoveryPath = `${recoveryPath}&importJob=${importJobId}&possessionAfter=${first.tenancyId}#scheduled-possession`;
  const exactPage = (url: URL, expected: string) => `${url.pathname}${url.search}${url.hash}` === expected;
  const held = page.getByRole("heading", { name: "Held recovery property" }).locator("..");
  const recordCutoverReview = async () => {
    const button = page.getByRole("button", { name: "Record cutover review", exact: true });
    await page.locator("form").filter({ has: button }).getByRole("checkbox").check();
    await button.click();
  };

  type StageEvidence = {
    reviews: { id: string; proofHash: string; proof: unknown }[];
    actions: { id: string; reviewId: string; proofHash: string; version: number; state: string; operationKey: string }[];
    audits: { operationKey: string; receipt: unknown }[];
    tenancies: unknown[];
  };
  const readStageEvidence = () => nativeSql<StageEvidence>(`begin read only;
    select jsonb_build_object(
      'reviews',(select jsonb_agg(jsonb_build_object('id',r.id,'proofHash',r.proof_hash,'proof',r.proof_summary,'actor',r.recorded_by)
        order by r.recorded_at,r.id) from private.assisted_cutover_reviews r where r.organization_id=${org} and r.assessment_id=${assessmentId}),
      'actions',(select jsonb_agg(jsonb_build_object('id',s.id,'reviewId',s.review_id,'proofHash',s.proof_hash,'version',s.version,
        'state',s.state,'actor',s.actor_user_id,'operationKey',s.operation_key,'propertyId',s.property_id,'tenancyIds',s.tenancy_ids,
        'recordedAt',s.recorded_at) order by s.version) from private.assisted_possession_actions s
        where s.organization_id=${org} and s.import_job_id=${job}),
      'audits',(select jsonb_agg(jsonb_build_object('operationKey',a.correlation_id,'receipt',a.after_data)
        order by (a.after_data->>'version')::integer) from audit.audit_events a where a.organization_id=${org}
        and a.action_code in ('assisted_implementation.possession_held','assisted_implementation.possession_released')),
      'tenancies',(select jsonb_agg(jsonb_build_object('id',t.id,'stage',t.assisted_possession_stage,'status',t.status,
        'signedVersionId',l.signed_document_version_id) order by u.unit_code) from public.tenancies t
        join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
        join public.units u on u.organization_id=t.organization_id and u.id=t.unit_id where t.organization_id=${org})
    ); commit;`);
  const readSideEffects = () => nativeSql<Record<string, unknown>>(`begin read only;
    select jsonb_build_object(
      'charges',(select count(*) from public.charges where organization_id=${org}),
      'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
      'rentSchedules',(select jsonb_agg(to_jsonb(s) order by s.id) from public.charge_schedules s where s.organization_id=${org}),
      'invitations',(select count(*) from public.invitations where organization_id=${org}),
      'notificationJobs',(select count(*) from private.notification_jobs where organization_id=${org}),
      'paymentAttempts',(select count(*) from public.payment_attempts where organization_id=${org}),
      'providerConnections',(select count(*) from public.provider_connections),
      'providerPaymentWebhooks',(select count(*) from private.provider_webhook_events),
      'providerBillingWebhooks',(select count(*) from private.platform_billing_events),
      'providerMailEvents',(select count(*) from private.resend_notification_events),
      'providerDeliveries',(select count(*) from private.notification_deliveries)
    ); commit;`);

  await test.step("require real owner TOTP for the selected recovery page and verify the original source", async () => {
    await page.goto(`${recoveryPath}#scheduled-possession`);
    await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Unit 1A" })).toHaveCount(0);
    await page.getByRole("link", { name: "Continue to security check" }).click();
    await page.getByRole("button", { name: "Set up authenticator" }).click();
    await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
    const factor = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
    if (!factor) throw new Error("The local recovery MFA enrollment secret was missing.");
    await page.getByLabel("Six-digit code").fill(authenticatorCode(factor));
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL((url) => `${url.pathname}${url.search}${url.hash}` === `${recoveryPath}#scheduled-possession`);
    await page.getByText("Exact import evidence", { exact: true }).click();
    for (const evidence of [validated.validationHash, versionId, sourceSha256, proof.proofHash, proof.reportDocumentId]) {
      await expect(page.getByText(evidence, { exact: true })).toBeVisible();
    }
    await expect(page.getByText("1 original postings verified · 0 later reversed", { exact: true })).toBeVisible();
    const download = page.getByRole("link", { name: "Download exact source file" });
    await expect(download).toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
    const original = await page.request.get((await download.getAttribute("href"))!);
    expect(original.ok()).toBe(true);
    expect(await original.body()).toEqual(csv);
  });

  await test.step("open the exact property from the second property page", async () => {
    await page.goto(`${assistedPath}?importJob=${importJobId}#scheduled-possession`);
    await expect(page.getByRole("heading", { name: "Extra recovery property", exact: true })).toHaveCount(additional.length);
    await expect(held).toHaveCount(0);
    await page.getByRole("link", { name: "Next properties", exact: true }).click();
    await expect(page).toHaveURL((url) => url.searchParams.get("importJob") === importJobId && url.searchParams.has("possessionPropertyAfter"));
    await expect(page.getByRole("heading", { name: "Extra recovery property", exact: true })).toHaveCount(0);
    await expect(held.getByRole("link", { name: "Review imported tenancies", exact: true })).toHaveAttribute("href", exactRecoveryPath);
    await held.getByRole("link", { name: "Review imported tenancies", exact: true }).click();
    await expect(page).toHaveURL((url) => exactPage(url, exactRecoveryPath));
    await expect(held.getByRole("heading", { name: "Unit 1A", exact: true })).toBeVisible();
  });

  await test.step("review the exact held property, existing move-in page and linked opening balance", async () => {
    await recordCutoverReview();
    await expect(page.getByText(/Current cutover review recorded/)).toBeVisible();
    await expect(page).toHaveURL((url) => exactPage(url, exactRecoveryPath));
    await held.getByRole("checkbox").check();
    await held.getByRole("button", { name: "Hold scheduled possession" }).click();
    await expect(page).toHaveURL((url) => exactPage(url, exactRecoveryPath));
    await expect(held.getByText(/Hold recorded.*2 of 2 scheduled/)).toBeVisible();
    await expect(held.getByRole("heading", { name: "Unit 1A" })).toBeVisible();
    asOwner(`record_tenancy_move_in(${org},${literal(second.tenancyId)},0,${literal(randomUUID())},'plan',${literal(start)},null,null,false)`);
    await page.reload();
    const openingUnit = held.getByRole("heading", { name: "Unit 1A" }).locator("..");
    const plannedUnit = held.getByRole("heading", { name: "Unit 2B" }).locator("..");
    await expect(openingUnit.getByText(/Signed agreement needs review · No handover recorded/)).toBeVisible();
    await expect(plannedUnit.getByText(/Signed agreement needs review · Handover planned/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Unit 9C" })).toHaveCount(0);
    await expect(held.getByRole("button", { name: "Release possession hold" })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("390px-assisted-possession-recovery.png"), fullPage: true });
    await openingUnit.getByRole("link", { name: "Review agreement and handover" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/tenancies/${tenancy}/move-in$`));
    await expect(page.getByRole("heading", { name: "Signed agreement for this import" })).toBeVisible();
    await page.goBack();
    await openingUnit.getByRole("link", { name: "Review tenancy accounting" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/tenancies/${tenancy}/closeout#tenancy-accounting$`));
    await expect(page.getByText("$900.00 owed", { exact: true })).toBeVisible();
    await page.goto(`${recoveryPath}&possessionAfter=${separate.tenancyId}#scheduled-possession`);
    await expect(held.getByRole("link", { name: "Return to first tenancies" })).toHaveAttribute("href", exactRecoveryPath);
    await expect(held.getByRole("heading", { name: "Unit 1A" })).toHaveCount(0);
    expect(readLedger()).toEqual(originalLedger);
  });

  await test.step("file exact agreements, refresh the review, and release only the held property", async () => {
    const heldEvidence = readStageEvidence();
    const before = readSideEffects();
    expect(heldEvidence.reviews).toHaveLength(1);
    expect(heldEvidence.reviews[0].proofHash).toBe(proof.proofHash);
    expect(heldEvidence.actions).toHaveLength(1);
    expect(heldEvidence.actions[0]).toMatchObject({ state: "held", version: 1, reviewId: heldEvidence.reviews[0].id });

    const signedVersions: string[] = [];
    const signedPdfReviews: { tenancyId: string; documentId: string; versionId: string; reviewedSha256: string; filedSha256: string;
      reviewLeftTenancyUnchanged: true; selectionChangeClearedConfirmation: true }[] = [];
    async function downloadSignedPdf(link: Locator, path: string) {
      await expect(link).toHaveAttribute("href", path);
      const [response, download] = await Promise.all([
        page.context().waitForEvent("response", (candidate) => candidate.url() === `${baseURL}${path}`
          && candidate.request().method() === "GET"),
        page.context().waitForEvent("download"),
        link.press("Enter"),
      ]);
      try {
        expect(response.status()).toBe(303);
        expect(new URL(download.url()).origin).toBe(new URL(apiOrigin).origin);
        return await readFile(await download.path());
      } finally {
        await download.delete();
      }
    }
    for (const member of [first, second]) {
      await page.goto(`${recoveryPath}#scheduled-possession`);
      const unit = held.getByRole("heading", { name: `Unit ${member.unitCode}`, exact: true }).locator("..");
      await unit.getByRole("link", { name: "Review agreement and handover", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/app/tenancies/${member.tenancyId}/move-in$`));
      await page.getByText("Upload a signed lease PDF", { exact: true }).click();
      const filename = `signed-recovery-${member.unitCode}.pdf`;
      const pdf = syntheticPdf(filename);
      const expectedSha256 = createHash("sha256").update(pdf).digest("hex");
      await page.locator("#document-title").fill(`Signed agreement ${member.unitCode}`);
      await page.locator("#document-file").setInputFiles({ name: filename, mimeType: "application/pdf", buffer: pdf });
      const signed = await finalize("Upload securely");
      const choice = page.getByLabel("Scanned signed agreement");
      const review = page.getByRole("link", { name: "Review selected signed PDF", exact: true });
      await expect(page.getByText(/document is quarantined/)).toBeVisible();
      await expect(choice).toHaveCount(0);
      await expect(review).toHaveCount(0);
      settleLocalScan(signed.versionId, expectedSha256);
      await page.reload();
      await expect(review).toHaveCount(0);
      await choice.selectOption(signed.versionId);
      const file = page.getByRole("button", { name: "File signed PDF", exact: true });
      const confirm = page.locator("form").filter({ has: file }).getByRole("checkbox");
      await confirm.check();
      await choice.selectOption("");
      await expect(confirm).not.toBeChecked();
      await expect(review).toHaveCount(0);
      await choice.selectOption(signed.versionId);
      await expect(review).toHaveAttribute("target", "_blank");
      const exactPath = `/api/v1/documents/${signed.documentId}/download?versionId=${signed.versionId}`;
      const beforeReview = readStageEvidence();
      const effectsBeforeReview = readSideEffects();
      expect(beforeReview.tenancies).toContainEqual({ id: member.tenancyId, stage: "held", status: "scheduled", signedVersionId: null });
      const reviewedBytes = await downloadSignedPdf(review, exactPath);
      expect(reviewedBytes).toEqual(pdf);
      const reviewedSha256 = createHash("sha256").update(reviewedBytes).digest("hex");
      expect(reviewedSha256).toBe(expectedSha256);
      expect(readStageEvidence()).toEqual(beforeReview);
      expect(readSideEffects()).toEqual(effectsBeforeReview);
      expect(readLedger()).toEqual(originalLedger);
      await expect(confirm).not.toBeChecked();
      await confirm.check();
      await file.click();
      await expect(page.getByText("The exact signed PDF version is filed on this tenancy.")).toBeVisible();
      await page.reload();
      const filed = page.getByRole("link", { name: "Download filed signed PDF", exact: true });
      await expect(review).toHaveCount(0);
      const filedBytes = await downloadSignedPdf(filed, exactPath);
      expect(filedBytes).toEqual(reviewedBytes);
      const filedSha256 = createHash("sha256").update(filedBytes).digest("hex");
      expect(filedSha256).toBe(reviewedSha256);
      signedVersions.push(signed.versionId);
      signedPdfReviews.push({ tenancyId: member.tenancyId, documentId: signed.documentId, versionId: signed.versionId, reviewedSha256, filedSha256,
        reviewLeftTenancyUnchanged: true, selectionChangeClearedConfirmation: true });
    }

    await page.goto(`${recoveryPath}#scheduled-possession`);
    await expect(held.getByText(/Hold recorded.*2 of 2 scheduled.*2 signed agreements filed/)).toBeVisible();
    await expect(page.getByText(/Historical cutover review/)).toBeVisible();
    const historical = heldEvidence.reviews[0];
    const currentProof = nativeSql<{ proofHash: string }>(`begin read only;
      select private.assisted_cutover_proof(${org},${assessmentId}); commit;`);
    expect(currentProof.proofHash).not.toBe(historical.proofHash);
    const historicalReceipt = page.getByText("Recorded cutover receipt", { exact: true });
    const recorded = page.locator("details").filter({ has: historicalReceipt });
    await historicalReceipt.click();
    await expect(recorded.getByText(historical.id, { exact: true })).toBeVisible();
    await expect(recorded.getByText(historical.proofHash, { exact: true })).toBeVisible();
    await expect(recorded.getByText(currentProof.proofHash, { exact: true })).toHaveCount(0);
    const currentEvidence = page.getByText("Exact import evidence", { exact: true });
    const current = page.locator("details").filter({ has: currentEvidence });
    await currentEvidence.click();
    await expect(current.getByText(currentProof.proofHash, { exact: true })).toBeVisible();
    await expect(current.getByText(historical.proofHash, { exact: true })).toHaveCount(0);
    const releaseButton = held.getByRole("button", { name: "Release possession hold", exact: true });
    await expect(releaseButton).toHaveCount(0);
    await recordCutoverReview();
    await expect(page.getByText(/Current cutover review recorded/)).toBeVisible();
    await expect(page).toHaveURL((url) => exactPage(url, exactRecoveryPath));
    await expect(historicalReceipt).toHaveCount(0);
    const refreshed = readStageEvidence();
    expect(refreshed.reviews).toHaveLength(2);
    expect(refreshed.reviews[0]).toEqual(heldEvidence.reviews[0]);
    expect(refreshed.reviews[1].proofHash).toBe(currentProof.proofHash);
    expect(refreshed.actions).toEqual(heldEvidence.actions);

    await page.goto(`${recoveryPath}&importJob=${randomUUID()}#scheduled-possession`);
    await expect(page.getByText("This scheduled possession link is unavailable", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Unit 1A" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Release possession hold", exact: true })).toHaveCount(0);
    const recover = page.getByRole("link", { name: "Review the current import", exact: true });
    await expect(recover).toHaveAttribute("href", exactRecoveryPath);
    await recover.click();
    await expect(held.getByRole("heading", { name: "Unit 1A" })).toBeVisible();
    await page.goto(continuedRecoveryPath);
    await expect(held.getByRole("heading", { name: "Unit 1A" })).toHaveCount(0);
    await expect(held.getByRole("heading", { name: "Unit 2B" })).toBeVisible();
    await expect(releaseButton).toBeVisible();
    await held.getByRole("checkbox").check();
    await releaseButton.click();
    await expect(page).toHaveURL((url) => exactPage(url, continuedRecoveryPath));
    await expect(held.getByText(/Hold released.*2 of 2 scheduled/)).toBeVisible();
    await expect(held.getByRole("heading", { name: "Unit 1A" })).toHaveCount(0);
    await expect(held.getByRole("heading", { name: "Unit 2B" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Early separate recovery property" }).locator("..").getByText(/No hold recorded.*1 of 1 scheduled/)).toBeVisible();
    await page.getByText("Exact import evidence", { exact: true }).click();
    await expect(page.getByText(refreshed.reviews[1].proofHash, { exact: true })).toBeVisible();
    const originalSource = await page.request.get(`/api/v1/documents/${documentId}/download?versionId=${versionId}`);
    expect(originalSource.ok()).toBe(true);
    expect(await originalSource.body()).toEqual(csv);

    const released = readStageEvidence();
    const release = released.actions[1];
    expect(released.reviews).toEqual(refreshed.reviews);
    expect(released.actions).toHaveLength(2);
    expect(released.actions[0]).toEqual(heldEvidence.actions[0]);
    expect(release).toMatchObject({ propertyId: first.propertyId, tenancyIds: [first.tenancyId, second.tenancyId].sort(),
      state: "released", version: 2, reviewId: refreshed.reviews[1].id, proofHash: refreshed.reviews[1].proofHash,
      actor: owner.data.user.id });
    expect(released.audits).toHaveLength(2);
    expect(released.audits[0]).toEqual(heldEvidence.audits[0]);
    expect(released.audits[1]).toMatchObject({ operationKey: release.operationKey, receipt: {
      stageActionId: release.id, state: "released", version: 2, importJobId, reviewId: release.reviewId, tenancies: 2,
    } });
    expect(released.tenancies).toEqual([
      { id: first.tenancyId, stage: "released", status: "scheduled", signedVersionId: signedVersions[0] },
      { id: second.tenancyId, stage: "released", status: "scheduled", signedVersionId: signedVersions[1] },
      { id: separate.tenancyId, stage: null, status: "scheduled", signedVersionId: null },
      ...heldEvidence.tenancies.slice(3),
    ]);
    expect(heldEvidence.tenancies.slice(3)).toHaveLength(additional.length);
    expect(readSideEffects()).toEqual(before);
    expect(readLedger()).toEqual(originalLedger);
    const receiptHref = `${assistedPath}?possessionReceipt=${first.propertyId}&importJob=${importJobId}`;
    await expect(held.getByRole("link", { name: "View recorded possession receipt", exact: true })).toHaveAttribute("href", receiptHref);

    const nextRow = { ...row, Property: "Later ready recovery property", Address: "698 Synthetic Avenue", Opening: "0" };
    const nextCsv = Buffer.from([Object.keys(nextRow).join(","), Object.values(nextRow).join(","), ""].join("\n"));
    await page.goto("/app/documents");
    await page.getByLabel("Title", { exact: true }).fill("Later recovery portfolio");
    await page.getByLabel("Document type", { exact: true }).selectOption("portfolio_import");
    await expect(page.getByLabel("Location", { exact: true })).toHaveValue("");
    await page.getByLabel("File", { exact: true }).setInputFiles({ name: "later-recovery.csv", mimeType: "text/csv", buffer: nextCsv });
    const nextSource = await finalize("Upload securely");
    expect(nextSource.versionId).not.toBe(versionId);
    settleLocalScan(nextSource.versionId, createHash("sha256").update(nextCsv).digest("hex"));
    const { importJobId: nextJobId } = asOwner<{ importJobId: string }>(`create_import_job(${org},'combined',${literal(nextSource.documentId)},
      ${literal(nextSource.versionId)},${json(Object.keys(nextRow))},${json([nextRow])},${literal(randomUUID())})`);
    const nextValidation = asOwner<{ status: string }>(`validate_combined_import(${literal(nextJobId)},${json(mapping)},
      ${json({ dedupeMode: "strict", dateLocale: "en-US" })})`);
    expect(nextValidation.status).toBe("ready");
    await page.goto(`${assistedPath}?importJob=${nextJobId}`);
    await page.getByRole("button", { name: "Record exact validation", exact: true }).click();
    await expect(page.getByRole("link", { name: "View import", exact: true })).toHaveAttribute("href", `/app/imports/${nextJobId}`);
    const effectsAfterNextValidation = readSideEffects();

    await page.goto(exactRecoveryPath);
    await expect(page.getByText("This scheduled possession link is unavailable", { exact: true })).toBeVisible();
    const retainedLink = page.getByRole("link", { name: "View recorded possession receipt", exact: true });
    await expect(retainedLink).toHaveAttribute("href", receiptHref);
    await retainedLink.click();
    await expect(page).toHaveURL(receiptHref);
    await expect(page.getByRole("heading", { name: "Recorded possession receipt", exact: true })).toBeVisible();
    await expect(page.getByText("Possession hold released", { exact: true })).toBeVisible();
    for (const value of [release.id, release.reviewId, release.proofHash]) {
      await expect(page.getByText(value, { exact: true })).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "View this import", exact: true })).toHaveAttribute("href", `/app/imports/${importJobId}`);
    await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Unit 1A" })).toHaveCount(0);
    await page.goto(`${assistedPath}?possessionReceipt=${separate.propertyId}&importJob=${importJobId}`);
    await expect(page.getByText("This possession receipt is unavailable", { exact: true })).toBeVisible();
    await expect(page.getByText(release.id, { exact: true })).toHaveCount(0);
    expect(readStageEvidence()).toEqual(released);
    expect(readLedger()).toEqual(originalLedger);
    expect(readSideEffects()).toEqual(effectsAfterNextValidation);
    await testInfo.attach("native tranche release and unchanged opening entries", {
      body: JSON.stringify({ held: heldEvidence, released, originalLedger, unchangedCounts: before,
        signedPdfReviews,
        exactOffPagePropertyRecovered: true, cutoverReviewRetainedProperty: true, propertyPageSizes: [25, 1],
        shownHistoricalReceipt: { reviewId: historical.id, proofHash: historical.proofHash },
        samePropertyAfterHold: true, samePropertyAndCursorAfterRelease: true,
        retainedPossessionReceipt: { releaseId: release.id, reviewId: release.reviewId, proofHash: release.proofHash, nextJobId },
        siblingReceiptDenied: true }, null, 2),
      contentType: "application/json",
    });
  });
});

test("an owner cancels an exact held import after a platform administrator closes its assessment", async ({ browser, page, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const [organizationId, entityId, bookId, assessmentId, platformActorId, documentId, versionId] = Array.from({ length: 7 }, () => randomUUID());
  const nonce = organizationId.slice(0, 12);
  const caseName = `Synthetic cancellation assessment ${nonce}`;
  const sourceName = `Cancellation CSV ${nonce}`;
  const filename = "cancel-held-import.csv";
  const sourcePath = `organizations/${organizationId}/organization/${organizationId}/${versionId}/${filename}`;
  const row = { Property: "Uncommitted fixture property", Type: "multifamily", Address: "622 Synthetic Avenue", City: "Richmond",
    State: "VA", Postal: "23220", Country: "US", TZ: "America/New_York", Unit: "A1" };
  const mapping = { propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City",
    subdivisionCode: "State", postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit" };
  const options = { dedupeMode: "strict", dateLocale: "en-US" };
  const csv = Buffer.from([Object.keys(row).join(","), Object.values(row).join(","), ""].join("\n"));
  const checksum = createHash("sha256").update(csv).digest("hex");
  const service = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  async function identity(role: string) {
    const email = `assisted-cancel-${role}-${nonce}@example.invalid`;
    const password = `local-fixture-${randomUUID()}`;
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user?.email_confirmed_at) throw new Error("Could not seed the expected confirmed cancellation identity.");
    return { id: data.user.id, email, password };
  }
  const [owner, administrator] = await Promise.all([identity("owner"), identity("reviewer")]);
  const uploaded = await service.storage.from("private-documents").upload(sourcePath, csv, { contentType: "text/csv" });
  expect(uploaded.error).toBeNull();

  const org = literal(organizationId);
  const assessment = literal(assessmentId);
  const doc = literal(documentId);
  const version = literal(versionId);
  const ownerActor = literal(owner.id);
  const platformUser = literal(administrator.id);
  // Seed an existing work area and accepted handoff. Case closure and import actions below go through their actual pages.
  nativeSql(`begin;
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values(${org},'Existing cancellation workspace',${literal("assisted-cancel-" + nonce)},'US','en-US','UTC','property_manager',${ownerActor});
    insert into public.organization_memberships(organization_id,user_id,role_code,status) values(${org},${ownerActor},'org_owner','active');
    insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,status) values(${org},'growth','US','active');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,status,created_by)
      values(${literal(entityId)},${org},'Synthetic import entity','Synthetic import entity','US','company','active',${ownerActor});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${literal(bookId)},${org},${literal(entityId)},'Synthetic import book','USD');
    insert into private.platform_actors(id,user_id,platform_role,display_name)
      values(${literal(platformActorId)},${platformUser},'platform_admin','Synthetic assessment administrator');
    insert into private.enterprise_assessments(id,operation_key,request_hash,company_name,contact_name,contact_email,regions,
      unit_range,property_range,current_system,needs,status,assigned_actor_id,accepted_at,validation_handoff_at)
      values(${assessment},gen_random_uuid(),'synthetic connected cancellation',${literal(caseName)},'Synthetic workspace owner',${literal(owner.email)},
        array['US'],'500_to_999','10_to_49','property_software',array['migration'],'validation_handoff',${literal(platformActorId)},now(),now());
    insert into public.documents(id,organization_id,document_type,title,created_by)
      values(${doc},${org},'portfolio_import',${literal(sourceName)},${ownerActor});
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values(${version},${org},${doc},1,'private-documents',${literal(sourcePath)},'text/csv',${csv.length},${literal(checksum)},${literal(filename)},${ownerActor},'clean');
    commit;`);
  const ownerClaims = literal(JSON.stringify({ sub: owner.id, aal: "aal1", role: "authenticated" }));
  const prepare = <T,>(call: string) => nativeSql<T>(`begin; set local role authenticated;
    set local request.jwt.claims=${ownerClaims}; select public.${call}; commit;`);
  const json = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;
  function readyJob() {
    const { importJobId } = prepare<{ importJobId: string }>(`create_import_job(${org},'portfolio',${doc},${version},
      ${json(Object.keys(row))},${json([row])},${literal(randomUUID())})`);
    const result = prepare<{ status: string; validationHash: string }>(`validate_portfolio_import(${literal(importJobId)},${json(mapping)},${json(options)})`);
    expect(result.status).toBe("ready");
    expect(result.validationHash).toMatch(/^[a-f0-9]{64}$/);
    return { importJobId, validationHash: result.validationHash };
  }
  const target = readyJob();
  const sibling = readyJob();
  expect(target.importJobId).not.toBe(sibling.importJobId);
  const job = literal(target.importJobId);
  const jobPath = `/app/imports/${target.importJobId}`;
  const stagePath = `/settings/assisted-implementation?importJob=${target.importJobId}`;
  const casePath = `/platform/assessments/${assessmentId}`;
  const originalPath = `/api/v1/documents/${documentId}/download?versionId=${versionId}`;
  const readJob = ({ importJobId }: { importJobId: string }) => nativeSql<Record<string, unknown>>(`begin read only;
    select jsonb_build_object('id',j.id,'status',j.status,'validationHash',j.validation_hash,'validatedAt',j.validated_at,
      'committedAt',j.committed_at,'sourceDocumentId',j.source_document_id,'sourceVersionId',j.source_document_version_id,
      'sourceSha256',v.sha256_hex,'sourceStatus',v.upload_status,
      'rowsHash',(select encode(sha256(convert_to(jsonb_agg(to_jsonb(r) order by r.row_number)::text,'UTF8')),'hex')
        from private.import_rows r where r.import_job_id=j.id))
    from public.import_jobs j join public.document_versions v on v.organization_id=j.organization_id and v.id=j.source_document_version_id
      and v.document_id=j.source_document_id where j.organization_id=${org} and j.id=${literal(importJobId)};
    commit;`);
  const readCase = () => nativeSql<{ status: string; revision: number; [key: string]: unknown }>(`begin read only;
    select jsonb_build_object('assessmentId',a.id,'status',a.status,'revision',a.revision,'acceptedAt',a.accepted_at,
      'handoffAt',a.validation_handoff_at,'assignedActorId',a.assigned_actor_id,
      'closures',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'actor',e.actor_user_id,'previous',e.before_data,'receipt',e.after_data,
          'outboxCount',(select count(*) from private.outbox_events o where o.aggregate_id=a.id
            and o.event_type=e.action_code and o.correlation_id=e.correlation_id)))
        from audit.audit_events e where e.resource_id=a.id and e.action_code='enterprise_assessment.close'),'[]'::jsonb))
    from private.enterprise_assessments a where a.id=${assessment};
    commit;`);
  const readValidation = () => nativeSql<{ id: string; revision: number; [key: string]: unknown }>(`begin read only;
    select jsonb_build_object('id',r.id,'revision',r.revision,'assessmentId',r.assessment_id,'importJobId',r.import_job_id,
      'validationHash',r.validation_hash,'actor',r.recorded_by,'recordedAt',r.recorded_at)
    from private.assisted_validation_receipts r where r.organization_id=${org} and r.assessment_id=${assessment} and r.import_job_id=${job};
    commit;`);
  const readActions = () => nativeSql<{ id: string; proofHash: string; proof: unknown; recordedAt: string; [key: string]: unknown }[]>(`begin read only;
    select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'state',s.state,'version',s.version,'assessmentId',s.assessment_id,
      'proofHash',s.proof_hash,'proof',s.proof,'actor',s.recorded_by,'recordedAt',s.recorded_at,
      'audit',(select jsonb_build_object('actor',a.actor_user_id,'receipt',a.after_data) from audit.audit_events a
        where a.organization_id=s.organization_id and a.resource_id=s.assessment_id and a.correlation_id=s.operation_key
          and a.action_code='assisted_implementation.import_stage_recorded'),
      'outboxCount',(select count(*) from private.outbox_events o where o.organization_id=s.organization_id and o.aggregate_id=s.assessment_id
        and o.correlation_id=s.operation_key and o.event_type='assisted_implementation.import_stage_recorded')) order by s.version),'[]'::jsonb)
    from private.assisted_import_stage_actions s where s.organization_id=${org} and s.import_job_id=${job};
    commit;`);
  const effects = () => nativeSql<Record<string, number>>(`begin read only;
    select jsonb_build_object('organizations',(select count(*) from public.organizations),
      'properties',(select count(*) from public.properties where organization_id=${org}),
      'units',(select count(*) from public.units where organization_id=${org}),
      'tenancies',(select count(*) from public.tenancies where organization_id=${org}),
      'charges',(select count(*) from public.charges where organization_id=${org}),
      'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
      'invitations',(select count(*) from public.invitations where organization_id=${org}),
      'notificationJobs',(select count(*) from private.notification_jobs where organization_id=${org}),
      'importCommits',(select count(*) from audit.audit_events where organization_id=${org} and action_code='import.committed'),
      'stripeConnections',(select count(*) from public.provider_connections),
      'paymentWebhooks',(select count(*) from private.provider_webhook_events),
      'billingWebhooks',(select count(*) from private.platform_billing_events),
      'mailEvents',(select count(*) from private.resend_notification_events),
      'notificationDeliveries',(select count(*) from private.notification_deliveries));
    commit;`);
  const before = effects();
  expect(before).toMatchObject({ properties: 0, units: 0, tenancies: 0, charges: 0, journals: 0, invitations: 0, notificationJobs: 0, importCommits: 0 });
  const siblingBefore = readJob(sibling);
  expect(siblingBefore).toMatchObject({ status: "ready", validationHash: sibling.validationHash });
  const jobBefore = readJob(target);
  expect(jobBefore).toMatchObject({ id: target.importJobId, status: "ready", sourceDocumentId: documentId,
    sourceVersionId: versionId, sourceSha256: checksum, sourceStatus: "clean", validationHash: target.validationHash, committedAt: null });
  const caseBefore = readCase();
  expect(caseBefore).toMatchObject({ status: "validation_handoff", assignedActorId: platformActorId, closures: [] });

  const platformContext = await browser.newContext({ baseURL, viewport: { width: 768, height: 900 } });
  try {
    const platformPage = await platformContext.newPage();
    const allowed = new Set([baseURL, new URL(apiOrigin).origin]);
    for (const actorPage of [page, platformPage]) {
      await actorPage.route("**/*", (route) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const approval = page.getByRole("button", { name: "Approve for import commit", exact: true });
    const cancel = page.getByRole("button", { name: "Cancel staged import", exact: true });
    await test.step("an MFA owner links and holds a current validation for the exact ready import", async () => {
      await signIn(page, owner.email, owner.password, jobPath);
      await page.getByRole("link", { name: "Review for assisted implementation", exact: true }).click();
      await expect(page).toHaveURL(stagePath);
      await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Continue to security check" }).click();
      await enrollLocalAuthenticator(page);
      await expect(page).toHaveURL(stagePath);
      await page.getByLabel("Assessment reference").fill(assessmentId);
      await page.getByRole("button", { name: "Link assessment to workspace" }).click();
      await page.getByRole("button", { name: "Record exact validation" }).click();
      await expect(page.getByText(checksum, { exact: true })).toBeVisible();
      await page.getByLabel("Hold this exact validation and source before committing.").check();
      await page.getByRole("button", { name: "Hold for owner review", exact: true }).click();
      await expect(page.getByText("Waiting for owner approval", { exact: true })).toBeVisible();
      await expect(approval).toBeVisible();
      await expect(cancel).toBeVisible();
    });
    const validation = readValidation();
    expect(validation).toMatchObject({ assessmentId, importJobId: target.importJobId, validationHash: target.validationHash, actor: owner.id });
    const held = readActions();
    expect(held).toMatchObject([{ state: "held", version: 1, assessmentId, actor: owner.id, outboxCount: 1,
      proof: { validationReceiptId: validation.id, validationHash: target.validationHash, sourceVersionId: versionId, sourceSha256: checksum } }]);
    expect(held[0].audit).toMatchObject({ actor: owner.id, receipt: { actionId: held[0].id, state: "held", version: 1,
      importJobId: target.importJobId, proofHash: held[0].proofHash, recordedAt: held[0].recordedAt } });

    await test.step("a separate MFA platform administrator closes the exact case and stale owner approval stops", async () => {
      await signIn(platformPage, administrator.email, administrator.password, casePath);
      await expect(platformPage.getByText("Business contact details require an additional security check.")).toBeVisible();
      await expect(platformPage.getByRole("button", { name: "Close assessment", exact: true })).toHaveCount(0);
      await platformPage.getByRole("link", { name: "Verify with MFA", exact: true }).click();
      await enrollLocalAuthenticator(platformPage);
      await expect(platformPage).toHaveURL(casePath);
      await expect(platformPage.getByRole("heading", { name: caseName, exact: true })).toBeVisible();
      await expect(platformPage.getByText(/^Handoff recorded /)).toBeVisible();
      await platformPage.getByRole("button", { name: "Close assessment", exact: true }).click();
      await expect(platformPage.getByText("Closed", { exact: true })).toBeVisible();
      await expect(platformPage.getByRole("button", { name: "Close assessment", exact: true })).toHaveCount(0);
      expect(readJob(target)).toEqual(jobBefore);
      expect(readActions()).toEqual(held);
      expect(readValidation()).toEqual(validation);

      await page.getByLabel("I reviewed this validation and its source for a separate import commit.").check();
      await approval.click();
      await expect(page.getByText("The recorded validation or source changed. Review the current import before trying again.", { exact: true })).toBeVisible();
      expect(readJob(target)).toEqual(jobBefore);
      expect(readActions()).toEqual(held);
    });
    const caseAfter = readCase();
    expect(caseAfter).toMatchObject({ ...caseBefore, status: "closed", revision: caseBefore.revision + 1,
      closures: [{ actor: administrator.id, previous: { status: "validation_handoff", assignedActorId: platformActorId },
        receipt: { assessmentId, status: "closed", revision: caseBefore.revision + 1, assignedActorId: platformActorId }, outboxCount: 1 }] });

    await test.step("the owner opens the exact held job, cancels it and can still download the original", async () => {
      await page.goto(jobPath);
      const recovery = page.getByRole("link", { name: "Manage staged import", exact: true });
      await expect(recovery).toHaveAttribute("href", stagePath);
      await recovery.click();
      await expect(page.getByText("The staged proof changed. The import is still held.", { exact: true })).toBeVisible();
      await expect(approval).toHaveCount(0);
      await page.getByLabel("Cancel this uncommitted job and keep its validation and review history.").check();
      await cancel.click();
      await expect(page.getByText("Staged import canceled", { exact: true })).toBeVisible();
      await expect(cancel).toHaveCount(0);
      await page.getByRole("link", { name: "View this import and its row preview", exact: true }).click();
      await expect(page).toHaveURL(jobPath);
      await expect(page.getByText("Import canceled", { exact: true })).toBeVisible();
      const original = page.getByRole("link", { name: "Download original source", exact: true });
      await expect(original).toHaveAttribute("href", originalPath);
      const signed = await page.request.get(originalPath, { maxRedirects: 0 });
      expect(signed.status()).toBe(303);
      const download = new URL(signed.headers().location!);
      expect(download.origin).toBe(new URL(apiOrigin).origin);
      const downloaded = await page.request.get(download.href, { maxRedirects: 0 });
      expect(downloaded.status()).toBe(200);
      expect(await downloaded.body()).toEqual(csv);
      await expect(page.getByText(target.validationHash, { exact: true })).toBeVisible();
      const savedMapping = page.getByRole("combobox", { name: "Property name *", exact: true });
      await expect(savedMapping).toHaveValue(mapping.propertyName);
      await expect(savedMapping).toBeDisabled();
      await expect(page.getByRole("button", { name: "Validate rows", exact: true })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Commit atomically", exact: true })).toBeDisabled();
      const api = `/api/v1/imports/${target.importJobId}`;
      expect((await page.request.post(`${api}/commit`, { data: { expectedValidationHash: target.validationHash } })).status()).toBe(422);
      expect((await page.request.post(`${api}/validate`, { data: { mapping, options } })).status()).toBe(422);
    });

    const actions = readActions();
    const canceled = actions[1];
    expect(actions).toHaveLength(2);
    expect(actions[0]).toEqual(held[0]);
    expect(canceled).toMatchObject({ state: "canceled", version: 2, assessmentId, actor: owner.id, proofHash: held[0].proofHash,
      proof: held[0].proof, outboxCount: 1, audit: { actor: owner.id, receipt: { actionId: canceled.id, state: "canceled", version: 2,
        importJobId: target.importJobId, proofHash: held[0].proofHash, recordedAt: canceled.recordedAt } } });

    await test.step("an MFA owner reopens the recorded cancellation without any stage controls", async () => {
      const receiptPath = `/settings/assisted-implementation?stageReceipt=${target.importJobId}`;
      const receiptLink = page.getByRole("link", { name: "View staged import receipt", exact: true });
      await expect(receiptLink).toHaveAttribute("href", receiptPath);
      await receiptLink.click();
      await expect(page).toHaveURL(receiptPath);
      await expect(page.getByRole("heading", { name: "Canceled staged import receipt", exact: true })).toBeVisible();
      const receipt = page.getByRole("main");
      await expect(receipt.getByText(canceled.id, { exact: true })).toBeVisible();
      await expect(receipt.getByText(canceled.proofHash, { exact: true })).toBeVisible();
      await expect(receipt.locator("time")).toHaveText(new Date(canceled.recordedAt).toISOString());
      await expect(receipt.getByRole("button")).toHaveCount(0);
      await page.getByRole("link", { name: "Return to this import", exact: true }).click();
      await expect(page).toHaveURL(jobPath);

      await page.goto(`/settings/assisted-implementation?stageReceipt=${sibling.importJobId}`);
      await expect(page.getByText("This staged import receipt is unavailable", { exact: true })).toBeVisible();
      await expect(page.getByText(canceled.id, { exact: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Return to this import", exact: true })).toHaveCount(0);
      expect(readActions()).toEqual(actions);
    });

    const jobAfter = readJob(target);
    expect(jobAfter).toEqual({ ...jobBefore, status: "canceled" });
    expect(readValidation()).toEqual(validation);
    expect(readCase()).toEqual(caseAfter);
    expect(readJob(sibling)).toEqual(siblingBefore);
    const after = effects();
    expect(after).toEqual(before);
    await testInfo.attach("assisted-import-cancellation-native-readback", { contentType: "application/json",
      body: JSON.stringify({ organizationId, targetBefore: jobBefore, targetAfter: jobAfter, sibling: siblingBefore,
        assessment: caseAfter, validation, actions, originalSha256: checksum, staleApprovalDenied: true,
        terminalRevalidationAndCommitDenied: true, canceledStageReceiptRecovered: true, siblingStageReceiptDenied: true,
        before, after }, null, 2) });
  } finally {
    await platformContext.close();
  }
});
