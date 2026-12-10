import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";
import { syntheticPdf } from "./financial-fixture-auth";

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
  const rows = [row, { ...row, Unit: "2B", First: "Second", Opening: "0" },
    { ...row, Property: "Separate recovery property", Address: "591 Synthetic Avenue", Unit: "9C", Opening: "0" }];
  const csv = Buffer.from([Object.keys(row).join(","), ...rows.map((record) => Object.values(record).join(",")), ""].join("\n"));
  const sourceSha256 = createHash("sha256").update(csv).digest("hex");
  const mapping = { propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City", subdivisionCode: "State",
    postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit", primaryFirstName: "First", primaryLastName: "Last",
    leaseStartDate: "Start", rentAmountMinor: "Rent", rentFrequency: "Freq", currencyCode: "Currency", openingBalanceMinor: "Opening" };
  const finalize = async () => {
    const finalized = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
    await page.getByRole("button", { name: "Upload securely" }).click();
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
  await page.getByRole("link", { name: "Upload a portfolio CSV or Excel file" }).click();
  await page.locator("#document-title").fill("Original recovery portfolio");
  await page.locator("#document-type").selectOption("portfolio_import");
  await page.locator("#document-file").setInputFiles({ name: "recovery-source.csv", mimeType: "text/csv", buffer: csv });
  const { documentId, versionId } = await finalize();
  settleLocalScan(versionId, sourceSha256);

  asOwner(`claim_assisted_workspace(${org},${assessmentId},${literal(randomUUID())})`);
  const { importJobId } = asOwner<{ importJobId: string }>(`create_import_job(${org},'combined',${literal(documentId)},${literal(versionId)},
    ${json(Object.keys(row))},${json(rows)},${literal(randomUUID())})`);
  const job = literal(importJobId);
  const validated = asOwner<{ status: string; validationHash: string }>(`validate_combined_import(${job},${json(mapping)},
    ${json({ dedupeMode: "strict", dateLocale: "en-US" })})`);
  expect(validated.status).toBe("ready");
  const validationHash = literal(validated.validationHash);
  asOwner(`record_assisted_import_validation(${org},${assessmentId},0,${job},${validationHash},${literal(randomUUID())})`);
  expect(asOwner(`commit_combined_import(${job},${validationHash})`)).toMatchObject({ status: "completed", committed: {
    properties: 2, tenancies: 3, openingBalances: 1,
  } });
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

  await test.step("review the exact held property, existing move-in page and linked opening balance", async () => {
    await recordCutoverReview();
    await expect(page.getByText(/Current cutover review recorded/)).toBeVisible();
    await held.getByRole("checkbox").check();
    await held.getByRole("button", { name: "Hold scheduled possession" }).click();
    await expect(held.getByText(/Hold recorded.*2 of 2 scheduled/)).toBeVisible();
    asOwner(`record_tenancy_move_in(${org},${literal(second.tenancyId)},0,${literal(randomUUID())},'plan',${literal(start)},null,null,false)`);
    await held.getByRole("link", { name: "Review imported tenancies" }).click();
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
    await expect(held.getByRole("link", { name: "Return to first tenancies" })).toHaveAttribute("href", `${recoveryPath}#scheduled-possession`);
    await expect(held.getByRole("heading", { name: "Unit 1A" })).toHaveCount(0);
    expect(readLedger()).toEqual(originalLedger);
  });

  await test.step("file exact agreements, reject the previous review, and release only the held property", async () => {
    const heldEvidence = readStageEvidence();
    const before = readSideEffects();
    expect(heldEvidence.reviews).toHaveLength(1);
    expect(heldEvidence.reviews[0].proofHash).toBe(proof.proofHash);
    expect(heldEvidence.actions).toHaveLength(1);
    expect(heldEvidence.actions[0]).toMatchObject({ state: "held", version: 1, reviewId: heldEvidence.reviews[0].id });

    const signedVersions: string[] = [];
    for (const member of [first, second]) {
      await page.goto(`${recoveryPath}#scheduled-possession`);
      const unit = held.getByRole("heading", { name: `Unit ${member.unitCode}`, exact: true }).locator("..");
      await unit.getByRole("link", { name: "Review agreement and handover", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/app/tenancies/${member.tenancyId}/move-in$`));
      await page.getByText("Upload a signed lease PDF", { exact: true }).click();
      const filename = `signed-recovery-${member.unitCode}.pdf`;
      const pdf = syntheticPdf(filename);
      await page.locator("#document-title").fill(`Signed agreement ${member.unitCode}`);
      await page.locator("#document-file").setInputFiles({ name: filename, mimeType: "application/pdf", buffer: pdf });
      const signed = await finalize();
      await expect(page.getByText(/document is quarantined/)).toBeVisible();
      await expect(page.getByLabel("Scanned signed agreement")).toHaveCount(0);
      settleLocalScan(signed.versionId, createHash("sha256").update(pdf).digest("hex"));
      await page.reload();
      await page.getByLabel("Scanned signed agreement").selectOption(signed.versionId);
      const file = page.getByRole("button", { name: "File signed PDF", exact: true });
      await page.locator("form").filter({ has: file }).getByRole("checkbox").check();
      await file.click();
      await expect(page.getByText("The exact signed PDF version is filed on this tenancy.")).toBeVisible();
      signedVersions.push(signed.versionId);
    }

    await page.goto(`${recoveryPath}#scheduled-possession`);
    await expect(held.getByText(/Hold recorded.*2 of 2 scheduled.*2 signed agreements filed/)).toBeVisible();
    await expect(page.getByText(/Historical cutover review/)).toBeVisible();
    const releaseButton = held.getByRole("button", { name: "Release possession hold", exact: true });
    await expect(releaseButton).toHaveCount(0);
    await recordCutoverReview();
    await expect(page.getByText(/Current cutover review recorded/)).toBeVisible();
    const refreshed = readStageEvidence();
    expect(refreshed.reviews).toHaveLength(2);
    expect(refreshed.reviews[0]).toEqual(heldEvidence.reviews[0]);
    expect(refreshed.reviews[1].proofHash).not.toBe(proof.proofHash);
    expect(refreshed.actions).toEqual(heldEvidence.actions);

    const releaseForm = held.locator("form").filter({ has: releaseButton });
    // Submit the earlier reviewed values through the real owner action in the current AAL2 session.
    for (const [field, value] of Object.entries({ reviewId: heldEvidence.reviews[0].id, proofHash: proof.proofHash })) {
      await releaseForm.locator(`input[name="${field}"]`).evaluate((input: HTMLInputElement, stale) => { input.value = stale; }, value);
    }
    await releaseForm.getByRole("checkbox").check();
    await releaseButton.click();
    await expect(releaseForm.getByRole("alert")).toHaveText("The cutover proof changed. Review the current import evidence again.");
    expect(readStageEvidence().actions).toEqual(heldEvidence.actions);

    await page.goto(`${recoveryPath}#scheduled-possession`);
    await expect(releaseForm.locator('input[name="reviewId"]')).toHaveValue(refreshed.reviews[1].id);
    await expect(releaseForm.locator('input[name="proofHash"]')).toHaveValue(refreshed.reviews[1].proofHash);
    await releaseForm.getByRole("checkbox").check();
    await releaseButton.click();
    await expect(held.getByText(/Hold released.*2 of 2 scheduled/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Separate recovery property" }).locator("..").getByText(/No hold recorded.*1 of 1 scheduled/)).toBeVisible();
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
    ]);
    expect(readSideEffects()).toEqual(before);
    expect(readLedger()).toEqual(originalLedger);
    await testInfo.attach("native tranche release and unchanged opening entries", {
      body: JSON.stringify({ held: heldEvidence, released, originalLedger, unchangedCounts: before }, null, 2),
      contentType: "application/json",
    });
  });
});
