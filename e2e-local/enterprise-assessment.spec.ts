import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

const assessmentApi = "/api/v1/enterprise-assessments";
const reviewQueue = "/platform/assessments";
const assistedSettings = "/settings/assisted-implementation";
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const databaseUrl = process.env.CRECY_ENTERPRISE_ASSESSMENT_DB_URL!;
const sqlLiteral = (value: string) => "'" + value.replaceAll("'", "''") + "'";

function nativeSql<T>(statement: string, settings: Record<string, string> = {}): T {
  const api = new URL(apiOrigin);
  const db = new URL(databaseUrl);
  if (api.hostname !== "127.0.0.1" || api.protocol !== "http:" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN
    || db.hostname !== "127.0.0.1" || db.protocol !== "postgresql:" || db.pathname !== "/postgres") {
    throw new Error("Enterprise assessment qualification requires its disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("PG")) delete env[key];
  const binary = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const variables = Object.entries(settings).flatMap(([key, value]) => ["-v", key + "=" + value]);
  const result = spawnSync(binary, ["-XqAt", "-v", "ON_ERROR_STOP=1", ...variables, "-d", databaseUrl, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error("Disposable PostgreSQL command failed: " + (result.stderr?.trim() || "no response"));
  return JSON.parse(result.stdout.trim() || "null") as T;
}

type Receipt = { reference: string; receivedAt: string };
type AssessmentReadback = {
  cases: {
    id: string; company_name: string; status: string; accepted_at: string | null; validation_handoff_at: string | null;
  }[];
  claims: {
    assessmentId: string; organizationId: string; claimedBy: string; claimedAt: string;
    auditMatches: boolean[]; outboxMatches: boolean[];
  }[];
  workspaces: Record<string, number>;
  providers: Record<string, number>;
};

type Applicant = { company: string; name: string; email: string; range: "under_500" | "500_to_999" };

async function fillAssessment(page: Page, applicant: Applicant) {
  await expect(page.getByRole("heading", { name: "Request an implementation assessment" })).toBeVisible();
  await page.getByLabel("Company name").fill(applicant.company);
  await page.getByLabel("Contact name").fill(applicant.name);
  await page.getByLabel("Work email").fill(applicant.email);
  await page.getByLabel("Active units").selectOption(applicant.range);
  await page.getByLabel("Properties").selectOption("10_to_49");
  await page.getByLabel("United States", { exact: true }).check();
  await page.getByLabel("Current system").selectOption("property_software");
  await page.getByLabel("Portfolio and lease import").check();
}

async function expectReceipt(page: Page, receipt: Receipt) {
  expect(receipt.reference).toMatch(/^[a-f0-9-]{36}$/);
  expect(receipt.receivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  await expect(page.getByRole("heading", { name: "Assessment received" })).toBeVisible();
  await expect(page.getByText(receipt.reference, { exact: true })).toBeVisible();
}

async function submitAssessment(page: Page, applicant: Applicant) {
  await fillAssessment(page, applicant);
  const submitted = page.waitForResponse((response) => new URL(response.url()).pathname === assessmentApi
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Request assessment", exact: true }).click();
  const response = await submitted;
  expect(response.status()).toBe(201);
  const receipt = await response.json() as Receipt;
  await expectReceipt(page, receipt);
  return receipt;
}

async function enterReview(page: Page, user: { email: string; password: string }, path: string) {
  await page.goto("/login?next=" + encodeURIComponent(path));
  await page.getByLabel("Work email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => url.pathname === path);
  await expect(page.getByText("Business contact details require an additional security check.")).toBeVisible();
  await page.getByRole("link", { name: "Verify with MFA", exact: true }).click();
  await enrollLocalAuthenticator(page);
  await page.waitForURL((url) => url.pathname === path);
}

async function enterAssistedWorkspace(page: Page, user: { email: string; password: string }) {
  await signIn(page, user.email, user.password, assistedSettings);
  await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Assessment reference")).toHaveCount(0);
  await page.getByRole("link", { name: "Continue to security check" }).click();
  await enrollLocalAuthenticator(page);
  await expect(page).toHaveURL(assistedSettings);
}

test.use({ screenshot: "off", trace: "off" });

test("durable public assessment receipts survive scoped platform review, reassignment and closure", async ({ browser, page, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const nonce = randomUUID().slice(0, 12);
  const prefix = "Synthetic assessment " + nonce + " ";
  const authService = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  async function verifiedIdentity(email: string) {
    const password = "local-" + randomUUID();
    const { data, error } = await authService.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user?.email_confirmed_at) throw new Error("Could not seed the verified synthetic assessment identity.");
    return { userId: data.user.id, email, password };
  }

  async function staff(role: "platform_admin" | "support_agent", label: string, suffix: string) {
    const user = await verifiedIdentity("assessment-staff-" + suffix + "-" + nonce + "@example.invalid");
    const id = randomUUID();
    nativeSql("insert into private.platform_actors(id,user_id,platform_role,display_name) values (" +
      [id, user.userId, role, label].map(sqlLiteral).join(",") + ");");
    return { ...user, id, label };
  }

  const [admin, assigned, successor] = await Promise.all([
    staff("platform_admin", prefix + "administrator", "admin"),
    staff("support_agent", prefix + "specialist", "reviewer"),
    staff("support_agent", prefix + "replacement", "successor"),
  ]);
  const readbackSql = await readFile(resolve(process.cwd(), "e2e-local/enterprise-assessment-readback.sql"), "utf8");
  const readback = () => nativeSql<AssessmentReadback>(readbackSql, { company_prefix: prefix });

  // The intake offers bands. The fixture maps its exact example sizes to a
  // selected band and sends no exact unit count to the server.
  const exampleSizes = [
    { units: 499, label: "below", range: "under_500" },
    { units: 500, label: "at", range: "500_to_999" },
    { units: 501, label: "above", range: "500_to_999" },
  ] as const;
  const [below, at, above] = exampleSizes.map(({ label, range }) => ({
    company: prefix + label,
    name: "Synthetic contact " + nonce + " " + label,
    email: "assessment-" + label + "-" + nonce + "@example.invalid",
    range,
  }));
  const [owner, otherOwner] = await Promise.all([verifiedIdentity(at.email), verifiedIdentity(above.email)]);
  const organizationId = randomUUID();
  const workspaceName = "Existing assisted workspace " + nonce;
  nativeSql(`begin;
    insert into public.organizations (id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values (:'organization', :'workspace', :'slug', 'US', 'en-US', 'UTC', 'property_manager', :'owner');
    insert into public.organization_memberships (organization_id,user_id,role_code,status)
      values (:'organization', :'owner', 'org_owner', 'active'), (:'organization', :'other_owner', 'org_owner', 'active');
    commit;`, { organization: organizationId, workspace: workspaceName, slug: "assisted-handoff-" + nonce,
      owner: owner.userId, other_owner: otherOwner.userId });
  const before = readback();
  expect(before.cases).toEqual([]);
  expect(before.claims).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/pricing");
  await expect(page.getByText("500+ units", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Request an assessment", exact: true }).click();

  const receipts: { applicant: Applicant; receipt: Receipt }[] = [];
  await test.step("persist one real receipt when its first response is lost, then verify the adjacent bands", async () => {
    const attempts: { receipt: Receipt; key: string; payload: Record<string, unknown> }[] = [];
    const intakePattern = "**" + assessmentApi;
    await page.route(intakePattern, async (route) => {
      const result = await route.fetch();
      expect(result.status()).toBe(201);
      attempts.push({
        receipt: await result.json() as Receipt,
        key: route.request().headers()["idempotency-key"],
        payload: route.request().postDataJSON() as Record<string, unknown>,
      });
      if (attempts.length === 1) await route.abort("connectionreset");
      else await route.fulfill({ response: result });
    });
    try {
      await fillAssessment(page, at);
      const submit = page.getByRole("button", { name: "Request assessment", exact: true });
      await submit.click();
      await expect(page.getByRole("alert").filter({ hasText: /couldn.t confirm receipt/ })).toBeVisible();
      await expect(page.getByLabel("Work email")).toHaveValue(at.email);
      await submit.click();
      await expect(page.getByRole("heading", { name: "Assessment received" })).toBeVisible();
      expect(attempts).toHaveLength(2);
      expect(attempts[1]).toEqual(attempts[0]);
      expect(attempts[0].payload).toMatchObject({ unitRange: "500_to_999" });
      expect(attempts[0].payload).not.toHaveProperty("units");
      await expectReceipt(page, attempts[0].receipt);
      receipts.push({ applicant: at, receipt: attempts[0].receipt });
    } finally {
      await page.unroute(intakePattern);
    }

    await page.goto("/pilot");
    await expect(page.getByText("1–499 units", { exact: true })).toBeVisible();
    await expect(page.getByText("500+ units", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Request assessment", exact: true }).click();
    receipts.push({ applicant: above, receipt: await submitAssessment(page, above) });
    await page.goto("/enterprise");
    receipts.push({ applicant: below, receipt: await submitAssessment(page, below) });
    expect(new Set(receipts.map(({ receipt }) => receipt.reference)).size).toBe(3);
  });
  const casePath = reviewQueue + "/" + receipts[0].receipt.reference;

  const adminContext = await browser.newContext({ baseURL, viewport: { width: 960, height: 900 } });
  const assignedContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const successorContext = await browser.newContext({ baseURL, viewport: { width: 768, height: 900 } });
  const ownerContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const otherOwnerContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const allowed = new Set([baseURL, new URL(apiOrigin).origin]);
    for (const context of [ownerContext, otherOwnerContext]) {
      await context.route("**/*", (route) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    }
    const [adminPage, assignedPage, successorPage, ownerPage, otherOwnerPage] = await Promise.all([
      adminContext.newPage(), assignedContext.newPage(), successorContext.newPage(), ownerContext.newPage(), otherOwnerContext.newPage(),
    ]);
    await test.step("require staff MFA and reveal the exact case only after its assignment", async () => {
      await Promise.all([enterReview(adminPage, admin, reviewQueue), enterReview(assignedPage, assigned, casePath)]);
      await expect(assignedPage.getByText("This assessment is unavailable to your account.")).toBeVisible();
      await expect(assignedPage.getByText(at.email, { exact: true })).toHaveCount(0);
      for (const { applicant } of receipts) {
        const item = adminPage.getByRole("link", { name: applicant.company, exact: true }).locator("xpath=ancestor::li");
        await expect(item).toContainText(applicant.range === "under_500" ? "Fewer than 500 units" : "500–999 units");
        await expect(adminPage.getByText(applicant.email, { exact: true })).toHaveCount(0);
        await expect(adminPage.getByText(applicant.name, { exact: true })).toHaveCount(0);
      }
      await adminPage.getByRole("link", { name: at.company, exact: true }).click();
      await expect(adminPage).toHaveURL((url) => url.pathname === casePath);
      await adminPage.getByLabel("Responsible staff member").selectOption({ label: assigned.label });
      await adminPage.getByRole("button", { name: "Save assignment" }).click();
      await expect(adminPage.getByText("In review", { exact: true })).toBeVisible();

      await assignedPage.reload();
      await expect(assignedPage.getByText(at.email, { exact: true })).toBeVisible();
      await expect(assignedPage.getByRole("button", { name: "Save assignment" })).toHaveCount(0);
      await assignedPage.getByRole("button", { name: "Mark contacted" }).click();
      await expect(assignedPage.getByText("Contacted", { exact: true })).toBeVisible();
      await expect(assignedPage.getByRole("button", { name: "Accept for validation" })).toHaveCount(0);
      await adminPage.reload();
      await adminPage.getByRole("button", { name: "Accept for validation" }).click();
      await expect(adminPage.getByText("Accepted for validation", { exact: true })).toBeVisible();
      await assignedPage.reload();
      await assignedPage.getByRole("button", { name: "Record validation handoff" }).click();
      await expect(assignedPage.getByText("Validation handoff recorded", { exact: true })).toBeVisible();
    });

    await test.step("the verified original contact links the handed-off intake from a separate owner session", async () => {
      const { reference } = receipts[0].receipt;
      await expect(assignedPage.getByText(/^Workspace linked /)).toHaveCount(0);
      expect(readback().claims).toEqual([]);
      await Promise.all([enterAssistedWorkspace(ownerPage, owner), enterAssistedWorkspace(otherOwnerPage, otherOwner)]);
      for (const claimant of [ownerPage, otherOwnerPage]) {
        await expect(claimant.getByText(workspaceName, { exact: true })).toBeVisible();
        await claimant.getByLabel("Assessment reference").fill(reference);
      }
      await otherOwnerPage.getByRole("button", { name: "Link assessment to workspace", exact: true }).click();
      await expect(otherOwnerPage.getByText("Check for an accepted assessment using your verified work email.", { exact: true })).toBeVisible();
      expect(readback().claims).toEqual([]);

      await ownerPage.getByRole("button", { name: "Link assessment to workspace", exact: true }).click();
      await expect(ownerPage.getByRole("heading", { name: "Import validation", exact: true })).toBeVisible();
      await ownerPage.reload();
      await expect(ownerPage.getByText(reference, { exact: true })).toBeVisible();
      await expect(ownerPage.getByRole("button", { name: "Link assessment to workspace", exact: true })).toHaveCount(0);
      await assignedPage.reload();
      await expect(assignedPage.getByText(/^Workspace linked /)).toBeVisible();
      await expect(assignedPage.getByText(workspaceName, { exact: true })).toHaveCount(0);
      await expect(assignedPage.getByText(organizationId, { exact: true })).toHaveCount(0);
      await expect(assignedPage.getByRole("link", { name: "View import", exact: true })).toHaveCount(0);
    });

    await test.step("deny the former specialist's stale action and retain exact historical review after closure", async () => {
      await adminPage.reload();
      await expect(adminPage.getByText("Validation handoff recorded", { exact: true })).toBeVisible();
      await adminPage.getByLabel("Responsible staff member").selectOption({ label: successor.label });
      await adminPage.getByRole("button", { name: "Save assignment" }).click();
      await expect(adminPage.getByText(successor.label + " · Review ends", { exact: false })).toBeVisible();

      await assignedPage.getByRole("button", { name: "Close assessment" }).click();
      await expect(assignedPage.getByRole("alert").filter({ hasText: "The assessment could not be updated. Refresh and try again." })).toBeVisible();
      await assignedPage.reload();
      await expect(assignedPage.getByText("This assessment is unavailable to your account.")).toBeVisible();
      await expect(assignedPage.getByText(at.email, { exact: true })).toHaveCount(0);

      await enterReview(successorPage, successor, casePath);
      await expect(successorPage.getByText("Validation handoff recorded", { exact: true })).toBeVisible();
      await expect(successorPage.getByText(/^Workspace linked /)).toBeVisible();
      await successorPage.getByRole("button", { name: "Close assessment" }).click();
      await expect(successorPage.getByText("Closed", { exact: true })).toBeVisible();
      await expect(successorPage.getByRole("button", { name: "Close assessment" })).toHaveCount(0);
      await adminPage.goto(reviewQueue);
      await expect(adminPage.getByRole("link", { name: at.company, exact: true })).toHaveCount(0);
      await adminPage.getByRole("link", { name: "History", exact: true }).click();
      await adminPage.getByRole("link", { name: at.company, exact: true }).click();
      await expect(adminPage).toHaveURL((url) => url.pathname === casePath);
      await expect(adminPage.getByText("Closed", { exact: true })).toBeVisible();
      await expect(adminPage.getByText(/Accepted for validation on/)).toBeVisible();
      await expect(adminPage.getByText(/Handoff recorded/)).toBeVisible();
      await expect(adminPage.getByText(/^Workspace linked /)).toBeVisible();
      await ownerPage.reload();
      await expect(ownerPage.getByText(receipts[0].receipt.reference, { exact: true })).toBeVisible();
      await expect(ownerPage.getByText("This assessment is available for historical review.", { exact: true })).toBeVisible();
    });
  } finally {
    await Promise.all([adminContext.close(), assignedContext.close(), successorContext.close(),
      ownerContext.close(), otherOwnerContext.close()]);
  }

  const after = readback();
  expect(after.workspaces).toEqual({ ...before.workspaces, assistedClaims: before.workspaces.assistedClaims + 1 });
  expect(after.claims).toEqual([{
    assessmentId: receipts[0].receipt.reference, organizationId, claimedBy: owner.userId, claimedAt: expect.any(String),
    auditMatches: [true], outboxMatches: [true],
  }]);
  expect(after.providers).toEqual(before.providers);
  expect(after.cases).toHaveLength(3);
  for (const { applicant, receipt } of receipts) {
    expect(after.cases.find((item) => item.id === receipt.reference)).toMatchObject({
      company_name: applicant.company, unit_range: applicant.range, received_events: 1, received_audits: 1,
      events_with_contact_or_workspace: 0, status: applicant === at ? "closed" : "new",
    });
  }
  expect(after.cases.find((item) => item.company_name === at.company)).toMatchObject({
    assigned_actor_id: successor.id, revision: 7, accepted_at: expect.any(String), validation_handoff_at: expect.any(String),
    actions: [
      { version: 2, action: "assign", actorId: admin.userId },
      { version: 3, action: "contact", actorId: assigned.userId },
      { version: 4, action: "accept", actorId: admin.userId },
      { version: 5, action: "handoff", actorId: assigned.userId },
      { version: 6, action: "assign", actorId: admin.userId },
      { version: 7, action: "close", actorId: successor.userId },
    ],
  });
  await testInfo.attach("read-only enterprise assessment evidence", {
    body: JSON.stringify({ exampleSizes, before, after }, null, 2), contentType: "application/json",
  });
});
