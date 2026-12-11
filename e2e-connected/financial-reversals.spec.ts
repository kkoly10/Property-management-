import { test, expect } from "@playwright/test";

// Connected-mode E2E — receivable write-off + payment correction (both post reversing journals).
// Driven through the operator UI (the ledger tables are insert-revoked from browser roles, so
// these must run through their real commands). Fixture: one OPEN charge (to write off) and one
// succeeded MANUAL payment (to correct/reverse). Payment id passed via env.
const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;
const PAYMENT = process.env.E2E_PAYMENT_ID;
const TENANCY = process.env.E2E_PAYMENT_TENANCY_ID;
const CONFIGURED = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && EMAIL && PASSWORD);
test.skip(!CONFIGURED, "Set the connected env to run this leg.");

test.describe.configure({ mode: "serial" });

async function signIn(page: import("@playwright/test").Page, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.locator("#email").fill(EMAIL!);
  await page.locator("#password").fill(PASSWORD!);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
}

test("operator writes off the uncollectible September charge (6300 DR / 1100 CR)", async ({ page }) => {
  test.skip(!TENANCY, "Set E2E_PAYMENT_TENANCY_ID for the write-off leg.");
  await signIn(page, "/app/payments");
  await page.waitForURL(/\/app\/payments/, { timeout: 30_000 });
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

  const attempts: Array<{ key: string | undefined; body: string | null; status: number; receipt: unknown }> = [];
  await page.route("**/api/v1/receivable-write-offs", async (route) => {
    const request = route.request();
    const response = await route.fetch({ maxRetries: 0 });
    attempts.push({ key: request.headers()["idempotency-key"], body: request.postData(),
      status: response.status(), receipt: await response.json() });
    if (attempts.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });

  await section.getByRole("button", { name: "Write off", exact: true }).click();
  await expect(section.getByText("Write-off outcome unconfirmed", { exact: true })).toBeVisible();
  await expect(section.getByText("Not written off", { exact: true })).toHaveCount(0);
  await section.getByRole("button", { name: "Retry write-off", exact: true }).click();
  await expect(section.getByText(/Wrote off/i)).toBeVisible({ timeout: 30_000 });
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), status: 201,
    receipt: { tenancyId: TENANCY, chargeCount: 1, chargeIds: [chargeId], journalTransactionId: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
  expect(JSON.parse(attempts[0].body!)).toMatchObject({ tenancyId: TENANCY, chargeIds: [chargeId], reason });
  expect(attempts[1]).toEqual(attempts[0]);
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
