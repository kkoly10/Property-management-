import { test, expect } from "@playwright/test";

// Connected-mode E2E — maintenance lifecycle end to end against the live project.
// Resident submits a request; operator creates + assigns a work order, drives it through
// accept -> schedule -> start -> complete, then posts the cost (DR 6200 repairs / CR 2000 AP).
// Fixture (seeded out of band): one active vendor + org setting
// work_order_completion_evidence_required='false' (so completion needs no scanned photo).
const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;
const RES_EMAIL = process.env.E2E_RESIDENT_EMAIL;
const RES_PASSWORD = process.env.E2E_RESIDENT_PASSWORD;
const CONFIGURED = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && EMAIL && PASSWORD && RES_EMAIL && RES_PASSWORD);
test.skip(!CONFIGURED, "Set connected env + resident creds to run the maintenance leg.");

test.describe.configure({ mode: "serial" });

const TITLE = "E2E leaky faucet under the kitchen sink";

// Derive a valid future visit window at runtime (never a hardcoded calendar date).
function futureVisitWindow() {
  const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
  start.setHours(9, 0, 0, 0);
  const end = new Date(start);
  end.setHours(11, 0, 0, 0);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` +
    `T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return { start: fmt(start), end: fmt(end) };
}

async function signIn(page: import("@playwright/test").Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
}

test("resident submits a maintenance request", async ({ page }, testInfo) => {
  await signIn(page, RES_EMAIL!, RES_PASSWORD!, "/maintenance/new");
  await page.waitForURL(/\/maintenance\/new/, { timeout: 30_000 });
  const attempts: Array<{ key: string | undefined; body: string | null; status: number; receipt: unknown }> = [];
  await page.route("**/api/v1/maintenance-requests", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    const response = await route.fetch();
    attempts.push({
      key: request.headers()["idempotency-key"], body: request.postData(), status: response.status(), receipt: await response.json(),
    });
    // Only the browser loses the response after the ordinary command commits.
    if (attempts.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });

  await page.locator("#maintenance-home").selectOption({ index: 0 });
  await page.locator("#maintenance-category").selectOption("plumbing");
  const title = page.locator("#maintenance-title");
  await title.fill(TITLE);
  const description = "Water is dripping steadily from the faucet base and pooling in the cabinet.";
  await page.locator("#maintenance-description").fill(description);
  await page.getByRole("button", { name: "Submit request", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The request could not be confirmed." })).toBeVisible();
  await expect(title).toHaveValue(TITLE);
  await expect(title).toBeDisabled();
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toEqual({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), body: expect.any(String), status: 201,
    receipt: { maintenanceRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/), publicReference: expect.stringMatching(/^MR-[0-9A-F]{12}$/), status: "new" } });
  expect(JSON.parse(attempts[0].body!)).toMatchObject({ title: TITLE, description, category: "plumbing", evidenceDocumentIds: [] });

  const receipt = attempts[0].receipt as { maintenanceRequestId: string; publicReference: string };
  const exactPath = `/maintenance/${receipt.maintenanceRequestId}`;
  await page.getByRole("button", { name: "Confirm submission", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === exactPath);
  await expect(page.getByRole("heading", { name: TITLE, exact: true })).toBeVisible();
  await expect(page.getByText(receipt.publicReference, { exact: true })).toBeVisible();
  expect(attempts).toEqual([attempts[0], attempts[0]]);

  await page.goto("/maintenance");
  const recovered = page.getByRole("region", { name: "Your maintenance requests" }).getByRole("link", { name: new RegExp(TITLE, "i") });
  await expect(recovered).toHaveCount(1);
  await expect(recovered).toHaveAttribute("href", exactPath);
  await testInfo.attach("resident-maintenance-submission-replay", {
    contentType: "application/json",
    body: Buffer.from(JSON.stringify({ requestId: receipt.maintenanceRequestId, publicReference: receipt.publicReference,
      idempotencyKey: attempts[0].key, confirmations: attempts.length, identicalRequestAndReceipt: true })),
  });
});

test("operator runs the work order to completion and posts cost to the ledger", async ({ page }, testInfo) => {
  await signIn(page, EMAIL!, PASSWORD!, "/app/maintenance");
  await page.waitForURL(/\/app\/maintenance/, { timeout: 30_000 });
  await page.getByRole("link").filter({ hasText: new RegExp(TITLE, "i") }).first().click();
  await page.waitForURL(/\/app\/maintenance\/[0-9a-f-]{36}/, { timeout: 30_000 });

  // Create + assign through the ordinary form and lose the first response only in the browser.
  const requestId = new URL(page.url()).pathname.split("/").at(-1);
  const assignmentPath = "**/api/v1/work-orders";
  type WorkOrderReceipt = { workOrderId: string; publicReference: string; status: string; ownerApprovalStatus: string | null };
  const assignments: { body: string | null; actorId: string | undefined; key: string | undefined; status: number; receipt: WorkOrderReceipt }[] = [];
  await page.route(assignmentPath, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    const posted = await route.fetch({ maxRetries: 0 });
    assignments.push({ body: request.postData(), actorId: request.headers()["x-crecy-expected-actor"],
      key: request.headers()["idempotency-key"], status: posted.status(), receipt: await posted.json() as WorkOrderReceipt });
    if (assignments.length === 1) await route.fulfill({ status: 502, json: { error: "Synthetic gateway interruption after commit" } });
    else await route.fulfill({ response: posted });
  });
  const vendor = await page.locator("#wo-vendor option[value]:not([value=''])").first().getAttribute("value");
  expect(vendor, "an active vendor is required for the vendor transition fixture").toBeTruthy();
  await page.locator("#wo-vendor").selectOption(vendor!);
  const scope = "Replace the faucet cartridge and reseal the supply line.";
  await page.locator("#wo-scope").fill(scope);
  await page.locator("#wo-priority").selectOption("high");
  await page.getByRole("button", { name: /Create work order/i }).click();
  await expect(page.getByText("Work order creation unconfirmed", { exact: true })).toBeVisible();
  await expect(page.locator("#wo-scope")).toBeDisabled();
  await expect(page.locator("#wo-scope")).toHaveValue(scope);
  await expect(page.locator("#wo-vendor")).toBeDisabled();
  expect(assignments).toHaveLength(1);
  const assignment = assignments[0];
  expect(assignment).toMatchObject({ actorId: expect.stringMatching(/^[0-9a-f-]{36}$/), key: expect.stringMatching(/^[0-9a-f-]{36}$/),
    status: 201, receipt: { workOrderId: expect.stringMatching(/^[0-9a-f-]{36}$/), publicReference: expect.stringMatching(/^WO-[0-9A-F]{12}$/), status: "assigned" } });
  expect(JSON.parse(assignment.body!)).toMatchObject({ organizationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    maintenanceRequestId: requestId, vendorId: vendor, scope, officialPriority: "high", ownerApprovalRequired: false });

  await page.getByRole("button", { name: "Retry work order confirmation", exact: true }).click();
  await expect(page.getByText(`Work order ${assignment.receipt.publicReference} created`, { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(assignments).toEqual([assignment, assignment]);
  await page.unroute(assignmentPath);

  // Each transition dead-ends on a success alert (client state), so reload to get the next action.
  async function transition(clickName: RegExp, prep?: () => Promise<void>) {
    await page.reload({ waitUntil: "domcontentloaded" });
    if (prep) await prep();
    await page.getByRole("button", { name: clickName }).click();
    await expect(page.getByText(/Updated to/i)).toBeVisible({ timeout: 30_000 });
  }

  await transition(/Mark vendor accepted/i);
  await transition(/Schedule visit/i, async () => {
    const window = futureVisitWindow();
    await page.locator("#wo-start").fill(window.start);
    await page.locator("#wo-end").fill(window.end);
  });
  await transition(/Mark started/i);
  await transition(/Mark complete/i, async () => {
    await page.locator("#wo-summary").fill("Replaced the cartridge, reseated the supply line, verified no drip.");
  });

  // Work order completed -> post the cost. Reload so RecordCostForm renders.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#wo-cost-amount").fill("250.00");
  await page.locator("#wo-cost-currency").selectOption("USD");
  const costPath = /\/api\/v1\/work-orders\/[0-9a-f-]{36}\/cost$/;
  type CostReceipt = { workOrderId: string; journalTransactionId: string; amountMinor: number; currencyCode: string };
  const posts: { body: string | null; key: string | undefined; status: number; receipt: CostReceipt }[] = [];
  await page.route(costPath, async (route) => {
    const request = route.request();
    const posted = await route.fetch({ maxRetries: 0 });
    posts.push({ body: request.postData(), key: request.headers()["idempotency-key"],
      status: posted.status(), receipt: await posted.json() as CostReceipt });
    if (posts.length === 1) await route.fulfill({ status: 502, json: { error: "Synthetic gateway interruption after commit" } });
    else await route.fulfill({ response: posted });
  });
  await page.getByRole("button", { name: /Post cost to ledger/i }).click();
  await expect(page.getByText("Ledger posting unconfirmed", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Cost amount" })).toBeDisabled();
  expect(posts).toHaveLength(1);
  const first = posts[0];
  expect(first.status).toBe(201);
  expect(first.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(first.receipt).toMatchObject({ workOrderId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    journalTransactionId: expect.stringMatching(/^[0-9a-f-]{36}$/), amountMinor: 25000, currencyCode: "USD" });
  expect(first.receipt.workOrderId).toBe(assignment.receipt.workOrderId);
  await page.getByRole("button", { name: "Retry cost confirmation", exact: true }).click();
  await expect(page.getByText(/Cost posted to the ledger/i)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/recorded as a repairs expense/i)).toBeVisible();
  expect(posts).toEqual([first, first]);
  await page.unroute(costPath);
  await testInfo.attach("operator-work-order-cost-replay", { contentType: "application/json", body: JSON.stringify({
    ...first.receipt, idempotencyKey: first.key, confirmations: posts.length, identicalRequestAndReceipt: true,
  }) });
  await testInfo.attach("operator-work-order-assignment-replay", { contentType: "application/json", body: JSON.stringify({
    organizationId: JSON.parse(assignment.body!).organizationId, actorId: assignment.actorId, maintenanceRequestId: requestId,
    workOrderId: assignment.receipt.workOrderId, vendorId: vendor, publicReference: assignment.receipt.publicReference,
    idempotencyKey: assignment.key, confirmations: assignments.length, identicalRequestAndReceipt: true,
  }) });
});
