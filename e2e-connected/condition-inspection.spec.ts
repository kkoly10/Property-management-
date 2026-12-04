import { expect, test, type Page } from "@playwright/test";

const tenancyId = process.env.E2E_PAYMENT_TENANCY_ID;
const operatorEmail = process.env.E2E_EMAIL;
const operatorPassword = process.env.E2E_PASSWORD;
const residentEmail = process.env.E2E_RESIDENT_EMAIL;
const residentPassword = process.env.E2E_RESIDENT_PASSWORD;
const observedOn = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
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

test("operator shares a finalized inspection and reads the resident's recorded disagreement", async ({ page, browser, baseURL }) => {
  const operatorPath = `/app/tenancies/${tenancyId}/inspections`;
  const residentPath = "/home/inspections";
  await signIn(page, operatorEmail!, operatorPassword!, operatorPath);
  await page.getByRole("link", { name: "New inspection" }).click();
  await page.getByLabel("Purpose", { exact: true }).selectOption("periodic");
  await page.getByLabel("Observed date").fill(observedOn);
  await page.getByLabel("Room or item").fill(finding);
  await page.getByLabel("Condition", { exact: true }).selectOption("needs_attention");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.waitForURL((url) => url.pathname === operatorPath && url.searchParams.has("inspection"));
  const recordUrl = page.url();
  await page.getByRole("button", { name: "Finalize inspection" }).click();
  await expect(page.getByRole("button", { name: "Finalize inspection" })).toHaveCount(0);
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
