import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";

// Connected-mode E2E — receivable write-off + payment correction (both post reversing journals).
// Driven through the operator UI (the ledger tables are insert-revoked from browser roles, so
// these must run through their real commands). Fixture: one OPEN charge (to write off) and one
// succeeded MANUAL payment (to correct/reverse). Payment id passed via env.
const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;
const PAYMENT = process.env.E2E_PAYMENT_ID;
const TENANCY = process.env.E2E_PAYMENT_TENANCY_ID;
const ORGANIZATION = process.env.E2E_ORG_ID;
const reviewFixture = { email: process.env.E2E_WRITE_OFF_REVIEW_EMAIL, password: process.env.E2E_WRITE_OFF_REVIEW_PASSWORD,
  actorId: process.env.E2E_WRITE_OFF_REVIEW_ACTOR_ID, alternateOrg: process.env.E2E_WRITE_OFF_REVIEW_ALTERNATE_ORG_ID,
  database: process.env.E2E_WRITE_OFF_REVIEW_DATABASE_URL };
const CONFIGURED = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && EMAIL && PASSWORD);
test.skip(!CONFIGURED, "Set the connected env to run this leg.");

test.describe.configure({ mode: "serial" });

async function signIn(page: Page, next: string, email = EMAIL, password = PASSWORD) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.locator("#email").fill(email!);
  await page.locator("#password").fill(password!);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
}

async function selectOrganization(page: Page, organizationId: string) {
  await page.getByTestId("organization-switcher-options").locator(`button[name="organizationId"][value="${organizationId}"]`).click();
  await expect(page.getByTestId("organization-switcher")).toHaveAttribute("data-active-organization-id", organizationId);
}

function writeOffReadback(database: URL, secondOrg: string, chargeId: string, key: string) {
  const orgs = `(${quote(ORGANIZATION)},${quote(secondOrg)})`;
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
    env, encoding: "utf8", timeout: 15_000, input: `begin read only; with journals as (
      select id,organization_id,created_by from public.journal_transactions
      where organization_id in ${orgs} and transaction_type='receivable_write_off' and idempotency_key=${quote(`receivable-write-off:${key}`)}
    ) select jsonb_build_object(
      'charge',(select jsonb_build_object('status',status,'journal',voided_by_transaction_id,'minor',amount_minor)
        from public.charges where organization_id=${quote(ORGANIZATION)} and tenancy_id=${quote(TENANCY)} and id=${quote(chargeId)}),
      'journals',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'organizationId',organization_id,'actorId',created_by) order by id),'[]') from journals),
      'audits',(select count(*) from audit.audit_events a join journals j on j.organization_id=a.organization_id and j.id::text=a.after_data->>'journalTransactionId'
        where a.action_code='receivable.written_off'),
      'outbox',(select count(*) from private.outbox_events o join journals j on j.organization_id=o.organization_id and j.id::text=o.payload->>'journalTransactionId'
        where o.event_type='receivable.written_off'),
      'operations',(select count(*) from private.idempotency_records r where r.organization_id in ${orgs}
        and r.route='WriteOffReceivable' and r.idempotency_key=${quote(key)})); commit;`,
  });
  if (result.status !== 0) throw new Error("The disposable write-off readback failed.");
  return JSON.parse(result.stdout);
}

test("operator writes off the uncollectible September charge (6300 DR / 1100 CR)", async ({ page }, testInfo) => {
  test.skip(!TENANCY, "Set E2E_PAYMENT_TENANCY_ID for the write-off leg.");
  const reviewed = Object.values(reviewFixture).some(Boolean);
  const alternate = reviewFixture.alternateOrg;
  let database: URL | null = null;
  if (reviewed) {
    test.slow();
    if (Object.values(reviewFixture).some((value) => !value) || !ORGANIZATION || alternate === ORGANIZATION) {
      throw new Error("The local reviewed write-off fixture is incomplete.");
    }
    database = new URL(reviewFixture.database!);
    const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
    if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || !database.port
      || database.pathname !== "/postgres" || database.search || database.hash || api.hostname !== "127.0.0.1"
      || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) throw new Error("Use disposable loopback fixtures for the reviewed write-off.");
  }
  await signIn(page, "/app/payments", reviewFixture.email, reviewFixture.password);
  await page.waitForURL(/\/app\/payments/, { timeout: 30_000 });
  if (reviewed) await selectOrganization(page, ORGANIZATION!);
  const section = page.locator("#write-offs");
  const selection = `/app/payments?writeOffTenancy=${TENANCY}#write-offs`;
  await section.getByRole("link", { name: /Write off uncollectible for/ }).and(section.locator(`a[href="${selection}"]`)).click();
  await expect(page).toHaveURL(selection);
  const september = section.getByRole("checkbox", { name: /due 2026-09-20/ });
  await september.check();
  const chargeId = await september.inputValue();
  expect(chargeId).toMatch(/^[0-9a-f-]{36}$/);
  const reason = "Resident vacated; September balance uncollectible (E2E)";
  await section.getByLabel("Reason", { exact: true }).fill(reason);

  const attempts: Array<{ key: string; body: string | null; actor: string | undefined; status: number; receipt: unknown }> = [];
  let dropped = false;
  await page.route("**/api/v1/receivable-write-offs", async (route) => {
    const request = route.request();
    const response = await route.fetch({ maxRetries: 0 });
    attempts.push({ key: request.headers()["idempotency-key"] ?? "", body: request.postData(), actor: request.headers()["x-crecy-expected-actor-id"],
      status: response.status(), receipt: await response.json() });
    if (!dropped && response.status() === 201) {
      dropped = true;
      await route.abort("failed");
    } else await route.fulfill({ response });
  });

  const submitWriteOff = section.getByRole("button", { name: "Write off", exact: true });
  const retry = section.getByRole("button", { name: "Retry write-off", exact: true });
  const uncertain = section.getByText("Write-off outcome unconfirmed", { exact: true });
  const denied = section.getByText("The signed-in account or workspace changed. Return to the original account and workspace to continue.", { exact: true });
  const switcher = reviewed ? await page.context().newPage() : null;
  const readback = () => writeOffReadback(database!, alternate!, chargeId, attempts[0].key);
  try {
    if (switcher) {
      await switcher.goto("/app");
      await selectOrganization(switcher, alternate!);
      await submitWriteOff.click();
      await expect(denied).toBeVisible();
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({ status: 409, receipt: { code: "REVIEW_SCOPE_CHANGED" }, actor: reviewFixture.actorId });
      expect(readback()).toMatchObject({ charge: { status: "open", journal: null }, journals: [], audits: 0, outbox: 0, operations: 0 });
      await selectOrganization(switcher, ORGANIZATION!);
    }
    await submitWriteOff.click();
    await expect(uncertain).toBeVisible();
    await expect(section.getByText("Not written off", { exact: true })).toHaveCount(0);
    const first = attempts.find(({ status }) => status === 201)!;
    expect(first).toMatchObject({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), status: 201,
      receipt: { tenancyId: TENANCY, chargeCount: 1, chargeIds: [chargeId], journalTransactionId: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
    expect(JSON.parse(first.body!)).toMatchObject({ tenancyId: TENANCY, chargeIds: [chargeId], reason });
    const journalId = (first.receipt as { journalTransactionId: string }).journalTransactionId;
    const committed = reviewed ? readback() : null;
    if (switcher) {
      expect(committed).toMatchObject({ charge: { status: "written_off", journal: journalId },
        journals: [{ id: journalId, organizationId: ORGANIZATION, actorId: reviewFixture.actorId }], audits: 1, outbox: 1, operations: 1 });
      await selectOrganization(switcher, alternate!);
      await retry.click();
      await expect(denied).toBeVisible();
      await expect(uncertain).toBeVisible();
      expect(attempts[2]).toMatchObject({ status: 409, receipt: { code: "REVIEW_SCOPE_CHANGED" } });
      expect(readback()).toEqual(committed);
      await selectOrganization(switcher, ORGANIZATION!);
    }
    await retry.click();
    await expect(section.getByText(/Wrote off/i)).toBeVisible({ timeout: 30_000 });
    expect(attempts.map(({ status }) => status)).toEqual(reviewed ? [409, 201, 409, 201] : [201, 201]);
    const exact = ({ key, body, actor }: typeof attempts[number]) => ({ key, body, actor });
    expect(attempts.map(exact)).toEqual(Array.from({ length: attempts.length }, () => exact(first)));
    expect(attempts.at(-1)).toEqual(first);
    if (reviewed) {
      expect(readback()).toEqual(committed);
      await testInfo.attach("write-off-reviewed-context", { contentType: "application/json", body: JSON.stringify({
        organizationId: ORGANIZATION, actorId: reviewFixture.actorId, tenancyId: TENANCY, chargeId, journalTransactionId: journalId,
        idempotencyKey: first.key, upstreamStatuses: attempts.map(({ status }) => status), exactRequest: true,
        deniedBeforePosting: true, originalReceiptRecovered: true, oneJournalAndAuditAndOutbox: true,
      }) });
    }
  } finally {
    await page.unroute("**/api/v1/receivable-write-offs");
    await switcher?.close();
  }
});

test("operator reverses the mistaken manual payment (reversal journal)", async ({ page }, testInfo) => {
  test.skip(!PAYMENT, "Set E2E_PAYMENT_ID for the correction leg.");
  await signIn(page, `/app/payments/${PAYMENT}`);
  await page.waitForURL(new RegExp(`/app/payments/${PAYMENT}`), { timeout: 30_000 });
  const actions = page.getByRole("complementary", { name: "Payment actions" });
  const timeline = page.getByRole("region", { name: "Correction timeline" });
  const originalJournal = page.getByText("Original journal", { exact: true }).locator("..").locator("p").last();
  const originalJournalId = (await originalJournal.innerText()).trim();
  expect(originalJournalId).toMatch(/^[0-9a-f-]{36}$/);
  const reason = "Receipt entered against the wrong tenancy (E2E)";
  await actions.getByLabel("Correction type").selectOption("reversal");
  await actions.getByLabel("Why is this correction required?").fill(reason);
  await actions.getByRole("button", { name: "Review correction" }).click();

  type CorrectionReceipt = { paymentId: string; version: number; correctionType: string; paymentStatus: string;
    correctiveJournalTransactionId: string; correctedAt: string };
  const attempts: Array<{ key: string | undefined; body: string | null; status: number; receipt: CorrectionReceipt }> = [];
  await page.route(`**/api/v1/payments/${PAYMENT}/corrections`, async (route) => {
    const request = route.request();
    const response = await route.fetch({ maxRetries: 0 });
    attempts.push({ key: request.headers()["idempotency-key"], body: request.postData(),
      status: response.status(), receipt: await response.json() as CorrectionReceipt });
    if (attempts.length === 1) await route.fulfill({ status: 502, json: { error: "Synthetic gateway response lost" } });
    else await route.fulfill({ response });
  });

  await actions.getByRole("button", { name: "Confirm and post correction" }).click();
  await expect(actions.getByText("Correction outcome unconfirmed", { exact: true })).toBeVisible();
  await expect(actions.getByText("Correction stopped", { exact: true })).toHaveCount(0);
  await expect(actions.getByLabel("Why is this correction required?")).toBeDisabled();
  await actions.getByRole("button", { name: "Retry correction confirmation" }).click();
  await expect(actions.getByText("Correction posted", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(attempts).toHaveLength(2);
  const first = attempts[0];
  expect(first).toMatchObject({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), status: 200,
    receipt: { paymentId: PAYMENT, correctionType: "reversal", paymentStatus: "reversed",
      correctiveJournalTransactionId: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
  expect(first.receipt.correctiveJournalTransactionId).not.toBe(originalJournalId);
  expect(JSON.parse(first.body!)).toEqual({ organizationId: process.env.E2E_ORG_ID ?? expect.stringMatching(/^[0-9a-f-]{36}$/),
    expectedActorId: expect.stringMatching(/^[0-9a-f-]{36}$/), correctionType: "reversal", reason, expectedStatus: "succeeded",
    expectedVersion: first.receipt.version - 1 });
  expect(attempts[1]).toEqual(first);
  await expect(timeline.getByRole("listitem")).toHaveCount(1);
  await expect(timeline.getByText(reason, { exact: true })).toBeVisible();
  await expect(timeline.getByText(`journal ${first.receipt.correctiveJournalTransactionId}`, { exact: false })).toBeVisible();
  await expect(originalJournal).toHaveText(originalJournalId);
  await testInfo.attach("manual-correction-exact-retry", { contentType: "application/json", body: JSON.stringify({ paymentId: PAYMENT,
    originalJournalId, correctiveJournalId: first.receipt.correctiveJournalTransactionId, version: first.receipt.version,
    idempotencyKey: first.key, exactRetry: true, correctionTimelineRows: 1 }) });
});
