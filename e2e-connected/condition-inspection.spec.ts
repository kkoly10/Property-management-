import { expect, test, type Page } from "@playwright/test";

const tenancyId = process.env.E2E_PAYMENT_TENANCY_ID;
const operatorEmail = process.env.E2E_EMAIL;
const operatorPassword = process.env.E2E_PASSWORD;
const residentEmail = process.env.E2E_RESIDENT_EMAIL;
const residentPassword = process.env.E2E_RESIDENT_PASSWORD;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const observedOn = daysAgo(2);
const finding = "Kitchen faucet needs attention";
const comment = "The faucet was already leaking when this inspection was recorded.";

test.skip(!tenancyId || !operatorEmail || !operatorPassword || !residentEmail || !residentPassword,
  "The inspection journey needs the seeded tenancy and connected operator and resident accounts.");

async function signIn(page: Page, email: string, password: string, path: string) {
  await page.goto(`/login?next=${encodeURIComponent(path)}`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
}

async function saveDraft(page: Page, path: string, purpose: string, date: string, item: string, condition: string) {
  await page.goto(path);
  await page.getByRole("link", { name: "New inspection" }).click();
  await page.getByLabel("Purpose", { exact: true }).selectOption(purpose);
  await page.getByLabel("Observed date").fill(date);
  await page.getByLabel("Room or item").fill(item);
  await page.getByLabel("Condition", { exact: true }).selectOption(condition);
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.waitForURL((url) => url.pathname === path && url.searchParams.has("inspection"));
  return page.url();
}

async function finalize(page: Page) {
  await page.getByRole("button", { name: "Finalize inspection" }).click();
  await expect(page.getByRole("button", { name: "Finalize inspection" })).toHaveCount(0);
}

test("operator shares a finalized inspection and reads the resident's recorded disagreement", async ({ page, browser, baseURL }) => {
  const operatorPath = `/app/tenancies/${tenancyId}/inspections`;
  const residentPath = "/home/inspections";
  await signIn(page, operatorEmail!, operatorPassword!, operatorPath);
  const recordUrl = await saveDraft(page, operatorPath, "periodic", observedOn, finding, "needs_attention");
  await finalize(page);
  const recipients = page.getByLabel("Recipient", { exact: true });
  await expect(recipients.locator("option")).toHaveCount(2);
  await recipients.selectOption({ index: 1 });
  await page.getByRole("button", { name: "Share report" }).click();
  await expect(page.getByText("Awaiting response", { exact: true })).toBeVisible();

  const residentContext = await browser.newContext({ baseURL });
  try {
    const home = await residentContext.newPage();
    await signIn(home, residentEmail!, residentPassword!, residentPath);
    await home.getByRole("link", { name: `Periodic · ${observedOn}`, exact: true }).click();
    await expect(home.getByRole("heading", { name: "Periodic inspection", exact: true })).toBeVisible();
    await expect(home.getByText(finding, { exact: true })).toBeVisible();
    await home.getByLabel("Comment", { exact: true }).fill(comment);
    await home.getByRole("button", { name: "Record disagreement" }).click();
    await expect(home.getByText("Disagreement recorded", { exact: true })).toBeVisible();
    await home.reload();
    await expect(home.getByText(comment, { exact: true })).toBeVisible();
    await expect(home.getByRole("button", { name: "Record disagreement" })).toHaveCount(0);
  } finally {
    await residentContext.close();
  }

  await page.goto(recordUrl);
  await expect(page.getByText("Disagreement recorded", { exact: true })).toBeVisible();
  await expect(page.getByText(comment, { exact: true })).toBeVisible();
});

test("operator compares move-out condition with the previous finalized move-in inspection", async ({ page }) => {
  const path = `/app/tenancies/${tenancyId}/inspections`;
  const moveIn = daysAgo(6);
  await signIn(page, operatorEmail!, operatorPassword!, path);
  const priorUrl = await saveDraft(page, path, "move_in", moveIn, "Living room flooring", "good");
  await finalize(page);
  await saveDraft(page, path, "periodic", daysAgo(5), "Interim flooring note", "not_assessed");
  await saveDraft(page, path, "move_out", daysAgo(4), "Living room flooring", "worn");
  await finalize(page);

  await expect(page.getByRole("heading", { name: "Move-out inspection", exact: true })).toBeVisible();
  await expect(page.getByText("Worn", { exact: true })).toBeVisible();
  const comparison = page.locator("details").filter({ hasText: "Compare with the previous finalized inspection" });
  await comparison.locator("summary").click();
  await expect(comparison.getByText("Living room flooring", { exact: true })).toBeVisible();
  await expect(comparison.getByText("Good", { exact: true })).toBeVisible();
  await expect(comparison.getByText("Interim flooring note", { exact: true })).toHaveCount(0);
  await comparison.getByRole("link", { name: `Move-in · ${moveIn}`, exact: true }).click();
  await expect(page).toHaveURL(priorUrl);
  await expect(page.getByRole("heading", { name: "Move-in inspection", exact: true })).toBeVisible();
});
