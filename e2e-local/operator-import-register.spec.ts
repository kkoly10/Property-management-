import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { signIn } from "./maintenance-fixture";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";

const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const database = process.env.CRECY_IMPORT_REGISTER_E2E_DB_URL!;
const importsPath = "/app/imports";
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

function nativeSql<T>(statement: string): T {
  if (new URL(api).hostname !== "127.0.0.1" || new URL(database).hostname !== "127.0.0.1"
    || new URL(api).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Import register qualification requires its selected disposable loopback stack.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PG")));
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database, "-f", "-"], {
    env: { ...env, NODE_ENV: "test" }, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return JSON.parse(result.stdout.trim()) as T;
}

type Source = { documentId: string; versionId: string };
type Job = { id: string; status: string };
type View = "all" | "completed" | "attention";

async function uploadSource(page: Page, organizationId: string, title: string, filename: string, csv: Buffer): Promise<Source> {
  await page.goto("/app/documents");
  await page.locator("#document-title").fill(title);
  await page.locator("#document-type").selectOption("portfolio_import");
  await page.locator("#document-file").setInputFiles({ name: filename, mimeType: "text/csv", buffer: csv });
  const finalized = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
  await page.getByRole("button", { name: "Upload securely" }).click();
  const response = await finalized;
  expect(response.ok()).toBe(true);
  const source = await response.json() as Source;
  expect(source.documentId).toMatch(/^[0-9a-f-]{36}$/);
  expect(source.versionId).toMatch(/^[0-9a-f-]{36}$/);

  // The disposable fixture only claims its own workspace's upload, independently of any other queued scans.
  const run = `import-register-${randomUUID()}`;
  const claim = nativeSql<{ documentScanJobId: string; documentVersionId: string }>(
    `select private.claim_worker_fair_scan(${quote(organizationId)},${quote(run)});`,
  );
  expect(claim.documentVersionId).toBe(source.versionId);
  const checksum = createHash("sha256").update(csv).digest("hex");
  const receipt = nativeSql<{ documentVersionId: string; uploadStatus: string }>(`begin; set local role service_role;
    select public.complete_document_scan_attempt(${[claim.documentScanJobId, run, "clean", checksum,
      "connected_fixture", randomUUID()].map(quote).join(",")}); commit;`);
  expect(receipt).toMatchObject({ documentVersionId: source.versionId, uploadStatus: "clean" });
  return source;
}

test("the selected operator import register pages stable totals and opens the historical job", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const postgres = nativeSql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);

  const nonce = randomUUID().slice(0, 12);
  const slug = `import-register-${nonce}`;
  const otherTitle = `Other import workspace ${nonce}`;
  const oldTitle = `Historical portfolio source ${nonce}`;
  const newestTitle = `Recent portfolio source ${nonce}`;
  const oldFilename = "historical-portfolio.csv";
  const csv = Buffer.from([
    "Property Name,Property Type,Address,Locality,Country Code,Time Zone,Unit Code",
    "Synthetic Register Property,multifamily,120 Fixture Lane,Richmond,US,America/New_York,A1",
    "",
  ].join("\n"));
  const admin = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const identity = async (label: string) => {
    const email = `${slug}-${label}@example.invalid`;
    const password = `local-fixture-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user?.email_confirmed_at) throw new Error("Could not create a confirmed local operator.");
    return { id: created.data.user.id, email, password };
  };
  const [owner, outsider] = await Promise.all([identity("owner"), identity("outsider")]);
  const other = await admin.rpc("create_organization_as_actor", {
    p_actor_user_id: outsider.id, p_display_name: otherTitle, p_slug: `${slug}-other`, p_customer_path: "property_manager",
    p_headquarters_country_code: "US", p_default_locale: "en-US", p_default_time_zone: "America/New_York",
    p_terms_version: "operator_terms@fixture+privacy_notice@fixture#0123456789abcdef", p_idempotency_key: randomUUID(),
  });
  if (other.error || !other.data?.organizationId) throw new Error("Could not prepare the outsider's local workspace.");

  const operator = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const otherOperator = await browser.newContext({ baseURL });
  const page = await operator.newPage();
  const otherPage = await otherOperator.newPage();

  try {
    const { organizationId, old, newer, oldJobId } = await test.step("create real inventory and the first import with an exact private source", async () => {
      await signIn(page, owner.email, owner.password, "/onboarding/organization");
      await page.getByLabel("Workspace name").fill(`Import register ${nonce}`);
      await page.getByLabel("Workspace identifier").fill(slug);
      await page.locator('input[name="acceptedTerms"]').check();
      await page.getByRole("button", { name: "Create Crecy workspace" }).click();
      await expect(page).toHaveURL(/\/onboarding\/entity$/);
      await page.getByLabel("Legal name").fill("Synthetic Register Management Inc");
      await page.getByLabel("Display name").fill("Synthetic Register Management");
      await page.getByLabel("Accounting book name").fill("Fixture operating book");
      await expect(page.getByLabel("Functional currency")).toHaveValue("USD");
      await page.getByRole("button", { name: "Create entity and book" }).click();
      await expect(page).toHaveURL(/\/onboarding\/property$/);
      const organizationId = nativeSql<string>(`select to_json(id) from public.organizations where slug=${quote(slug)} and created_by=${quote(owner.id)};`);

      const old = await uploadSource(page, organizationId, oldTitle, oldFilename, csv);
      const newer = await uploadSource(page, organizationId, newestTitle, "recent-portfolio.csv", csv);
      await page.goto(`${importsPath}/new?sourceDocumentId=${old.documentId}`);
      await expect(page.getByLabel("Scanned spreadsheet source")).toHaveValue(old.documentId);
      await page.getByRole("button", { name: "Start import", exact: true }).click();
      await expect(page).toHaveURL(/\/app\/imports\/[0-9a-f-]{36}$/);
      const oldJobId = new URL(page.url()).pathname.split("/").at(-1)!;
      await page.getByText("Optional mappings", { exact: true }).click();
      for (const [field, heading] of Object.entries({ propertyName: "Property Name", propertyType: "Property Type",
        addressLine1: "Address", locality: "Locality", countryCode: "Country Code", timeZone: "Time Zone", unitCode: "Unit Code" })) {
        await page.locator(`#mapping-${field}`).selectOption(heading);
      }
      await page.getByRole("button", { name: "Validate rows", exact: true }).click();
      await expect(page.getByText("Validation hash", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Commit atomically", exact: true }).click();
      await expect(page.getByText("Import completed", { exact: true })).toBeVisible();
      return { organizationId, old, newer, oldJobId };
    });

    const jobs = nativeSql<Job[]>(`begin;
      insert into public.import_jobs(organization_id,import_type,status,source_document_id,source_document_version_id,created_by,created_at,committed_at)
      select ${quote(organizationId)},'portfolio',(case when n<=27 then 'completed' when n<=41 then 'mapping' when n<=54 then 'failed'
        when n=55 then 'ready' when n=56 then 'canceled' else 'uploaded' end)::public.import_status,
        ${quote(newer.documentId)},${quote(newer.versionId)},${quote(owner.id)},now(),case when n<=27 then now() end
      from generate_series(1,57) n;
      select jsonb_agg(jsonb_build_object('id',id,'status',status) order by created_at desc,id desc) from public.import_jobs
      where organization_id=${quote(organizationId)}; commit;`);
    const completed = jobs.filter(({ status }) => status === "completed");
    const attention = jobs.filter(({ status }) => status === "mapping" || status === "failed");
    expect([jobs.length, completed.length, attention.length]).toEqual([58, 28, 27]);
    expect(jobs.at(-1)?.id).toBe(oldJobId);

    const filters = page.getByRole("navigation", { name: "Queue filters" });
    const jobRegister = page.getByRole("list", { name: "Import jobs" });
    const labels: Record<View, string> = { all: "All (58)", completed: "Completed (28)", attention: "Needs attention (27)" };
    const pageSizes: Partial<Record<View, number[]>> = {};
    async function assertView(view: View, expected: Job[]) {
      await filters.getByRole("link", { name: labels[view], exact: true }).click();
      await expect(page).toHaveURL(`${baseURL}${importsPath}?view=${view}`);
      const reached: number[] = [];
      const next = page.getByRole("link", { name: "Next page", exact: true });
      for (let offset = 0; offset < expected.length; offset += 25) {
        for (const label of Object.values(labels)) await expect(filters.getByRole("link", { name: label, exact: true })).toBeVisible();
        await expect(filters.getByRole("link", { name: labels[view], exact: true })).toHaveAttribute("aria-current", "page");
        const window = expected.slice(offset, offset + 25);
        await expect.poll(() => jobRegister.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href"))))
          .toEqual(window.map(({ id }) => `${importsPath}/${id}`));
        reached.push(window.length);
        if (offset + 25 < expected.length) {
          const href = `${importsPath}?view=${view}&after=${view}.${window.at(-1)!.id}`;
          await expect(next).toHaveAttribute("href", href);
          await next.click();
          await expect(page).toHaveURL(`${baseURL}${href}`);
        }
      }
      await expect(next).toHaveCount(0);
      pageSizes[view] = reached;
    }

    await test.step("page all three filters in order, then follow the exact older source", async () => {
      await page.goto(importsPath);
      await assertView("all", jobs);
      await assertView("attention", attention);
      await assertView("completed", completed);
      await expect(jobRegister.getByRole("link", { name: new RegExp(newestTitle) })).toHaveCount(2);
      const oldest = jobRegister.getByRole("link", { name: new RegExp(oldTitle) });
      await expect(oldest).toHaveAttribute("href", `${importsPath}/${oldJobId}`);
      await oldest.click();
      await expect(page).toHaveURL(`${baseURL}${importsPath}/${oldJobId}`);
      await expect(page.getByRole("heading", { name: oldTitle, exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Download original source", exact: true }))
        .toHaveAttribute("href", `/api/v1/documents/${old.documentId}/download?versionId=${old.versionId}`);
    });

    await test.step("reject a wrong-view and stale cursor while keeping authoritative counts", async () => {
      const cursor = attention[24].id;
      await page.goto(`${importsPath}?view=completed&after=completed.${cursor}`);
      await expect(page.getByText("Import page unavailable", { exact: true })).toBeVisible();
      await expect(jobRegister).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Return to the first page", exact: true })).toHaveAttribute("href", `${importsPath}?view=completed`);
      expect(nativeSql<string>(`with changed as (update public.import_jobs set status='ready'
        where id=${quote(cursor)} and organization_id=${quote(organizationId)} and source_document_id=${quote(newer.documentId)}
        and status in ('mapping','failed') returning id) select to_json(id) from changed;`)).toBe(cursor);
      await page.goto(`${importsPath}?view=attention&after=attention.${cursor}`);
      await expect(page.getByText("Import page unavailable", { exact: true })).toBeVisible();
      await expect(filters.getByRole("link", { name: "Needs attention (26)", exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Return to the first page", exact: true }).click();
      await expect(page).toHaveURL(`${baseURL}${importsPath}?view=attention`);
      await expect(jobRegister.getByRole("link")).toHaveCount(25);
    });

    await test.step("deny the other signed-in workspace's attempts to open those records", async () => {
      await signIn(otherPage, outsider.email, outsider.password, importsPath);
      await expect(otherPage.getByRole("heading", { name: "No imports yet", exact: true })).toBeVisible();
      await otherPage.goto(`${importsPath}?view=all&after=all.${jobs[24].id}`);
      await expect(otherPage.getByRole("link", { name: "All (0)", exact: true })).toBeVisible();
      await expect(otherPage.getByText("Import page unavailable", { exact: true })).toBeVisible();
      await expect(otherPage.getByRole("list", { name: "Import jobs" })).toHaveCount(0);
      await otherPage.goto(`${importsPath}/${oldJobId}`);
      await expect(otherPage.getByText("Import not found", { exact: true })).toBeVisible();
      await expect(otherPage.getByRole("heading", { name: oldTitle, exact: true })).toHaveCount(0);
    });

    await testInfo.attach("operator import register", {
      body: JSON.stringify({ postgres, jobs: 58, tiedJobs: 57, completed: 28, attention: 27, pageSizes,
        exactOlderTitleAndOriginalVersion: true, wrongViewAndStaleCursorRestart: true, otherWorkspaceDenied: true }, null, 2),
      contentType: "application/json",
    });
  } finally {
    await Promise.all([operator.close(), otherOperator.close()]);
  }
});
