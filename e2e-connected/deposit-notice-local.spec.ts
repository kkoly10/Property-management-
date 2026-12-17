import { expect, test, type Page } from "@playwright/test";
import { connectedSupabaseOrigin } from "../src/test/connected-target";

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const residentPath = "/home/inspections";
const originalExplanation = "The external deposit register recorded a $25 deduction for the latch.";
const correctedExplanation = "The external deposit register has corrected the original deduction.";

test.skip(process.env.E2E_LOCAL_DEPOSIT_NOTICE !== "1", "Generate the opt-in local deposit notice fixture before running.");
test.use({ actionTimeout: 15_000 });

function fixture(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`The local deposit notice fixture is missing ${name}.`);
  return value;
}

async function signIn(page: Page, email: string, password: string, path: string) {
  await page.goto(`/login?next=${encodeURIComponent(path)}`);
  await page.getByLabel(/^(work )?email$/i).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
}

async function shareNotice(page: Page, entry: { value: string } | { label: string }, explanation: string) {
  await page.getByLabel("Resident", { exact: true }).selectOption({ label: "Casey Deposit" });
  await page.getByLabel("Deposit entry", { exact: true }).selectOption(entry);
  await page.getByLabel("Explanation for the resident").fill(explanation);
  await page.getByRole("button", { name: "Share deposit notice", exact: true }).click();
  await expect(page.getByText("Deposit notice shared in the resident portal.", { exact: true })).toBeVisible();
}

test("operator shares an evidenced deduction and correction with exactly one move-out recipient @external", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const target = new URL(connectedSupabaseOrigin(process.env));
  expect(loopbackHosts.has(target.hostname) && loopbackHosts.has(new URL(baseURL!).hostname),
    "The synthetic deposit journey requires a loopback app and Supabase instance.").toBe(true);
  const tenancyId = fixture("E2E_DEPOSIT_TENANCY_ID");
  const date = fixture("E2E_DEPOSIT_EFFECTIVE_ON");
  const evidenceId = fixture("E2E_DEPOSIT_EVIDENCE_VERSION_ID");
  const deductionId = fixture("E2E_DEPOSIT_DEDUCTION_ID");
  const internalPrefix = fixture("E2E_DEPOSIT_INTERNAL_PREFIX");
  const operatorPath = `/app/tenancies/${tenancyId}/inspections`;

  await signIn(page, fixture("E2E_EMAIL"), fixture("E2E_PASSWORD"), operatorPath);
  await page.goto(operatorPath);
  await page.getByRole("link", { name: "New inspection" }).click();
  await page.getByLabel("Purpose", { exact: true }).selectOption("move_out");
  await page.getByLabel("Observed date").fill(date);
  await page.getByLabel("Room or item").fill("Hall closet latch");
  await page.getByLabel("Condition", { exact: true }).selectOption("needs_attention");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await page.waitForURL((url) => url.pathname === operatorPath && url.searchParams.has("inspection"));
  const report = page.url();
  await page.getByLabel("Scanned version", { exact: true }).selectOption(evidenceId);
  await page.getByRole("button", { name: "Attach evidence", exact: true }).click();
  await expect(page.getByRole("link", { name: `${internalPrefix}-EVIDENCE · version 1`, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Finalize inspection", exact: true }).click();
  await expect(page.getByRole("button", { name: "Finalize inspection", exact: true })).toHaveCount(0);
  await page.getByLabel("Recipient", { exact: true }).selectOption({ label: "Casey Deposit" });
  await page.getByRole("button", { name: "Share report", exact: true }).click();
  await expect(page.getByText("Awaiting response", { exact: true })).toHaveCount(1);
  await page.getByLabel("Recipient", { exact: true }).selectOption({ label: "Avery Deposit" });
  await page.getByRole("button", { name: "Share report", exact: true }).click();
  await expect(page.getByText("Awaiting response", { exact: true })).toHaveCount(2);
  await shareNotice(page, { value: deductionId }, originalExplanation);

  const recipientContext = await browser.newContext({ baseURL });
  const coResidentContext = await browser.newContext({ baseURL });
  try {
    const recipient = await recipientContext.newPage();
    const coResident = await coResidentContext.newPage();
    await Promise.all([
      signIn(recipient, fixture("E2E_DEPOSIT_RECIPIENT_EMAIL"), fixture("E2E_DEPOSIT_RECIPIENT_PASSWORD"), residentPath),
      signIn(coResident, fixture("E2E_DEPOSIT_CORESIDENT_EMAIL"), fixture("E2E_DEPOSIT_CORESIDENT_PASSWORD"), residentPath),
    ]);
    for (const home of [recipient, coResident]) {
      await home.getByRole("link", { name: `Move-out · ${date}`, exact: true }).click();
      await expect(home.getByRole("heading", { name: "Move-out inspection", exact: true })).toBeVisible();
      await expect(home.getByText("Hall closet latch", { exact: true })).toBeVisible();
    }
    expect(recipient.url()).not.toBe(coResident.url());
    await expect(coResident.getByRole("heading", { name: "Deposit notices", exact: true })).toHaveCount(0);
    const original = recipient.getByRole("listitem").filter({ hasText: originalExplanation });
    await expect(original.getByText(`External deduction · ${date} · $25.00`, { exact: true })).toBeVisible();
    await expect(original.getByText("A correction is recorded for this entry.", { exact: true })).toHaveCount(0);

    await page.getByRole("link", { name: "Back to tenancy", exact: true }).click();
    await expect(page.getByText(`External reference ${internalPrefix}-DEDUCTION`, { exact: true })).toBeVisible();
    await page.getByRole("combobox").filter({
      has: page.getByRole("option", { name: "Correct an entry", exact: true }),
    }).selectOption("correction");
    await page.getByRole("combobox").filter({
      has: page.getByRole("option", { name: /^3 · External deduction ·/ }),
    }).selectOption(deductionId);
    await page.getByLabel("Correction reason", { exact: true }).fill(`${internalPrefix}-CORRECTION`);
    await page.getByRole("button", { name: "Save correction", exact: true }).click();
    await expect(page.getByText("Deposit record saved.", { exact: true })).toBeVisible();
    await page.goto(report);
    const correctionOption = page.getByLabel("Deposit entry", { exact: true })
      .getByRole("option", { name: /^Correction · .+ · entry 4$/ });
    await expect(correctionOption).toHaveCount(1);
    const correctionLabel = await correctionOption.textContent();
    expect(correctionLabel).toBeTruthy();
    await shareNotice(page, { label: correctionLabel! }, correctedExplanation);

    await recipient.reload();
    const correction = recipient.getByRole("listitem").filter({ hasText: correctedExplanation });
    await expect(correction).toBeVisible();
    await expect(original.getByText("A correction is recorded for this entry.", { exact: true })).toBeVisible();
    const originalId = await original.getAttribute("id");
    expect(originalId).toBeTruthy();
    await expect(correction.getByRole("link", { name: "View original notice", exact: true })).toHaveAttribute("href", `#${originalId}`);
    await coResident.reload();
    await expect(coResident.getByRole("heading", { name: "Move-out inspection", exact: true })).toBeVisible();
    await expect(coResident.getByRole("heading", { name: "Deposit notices", exact: true })).toHaveCount(0);
    for (const home of [recipient, coResident]) {
      const html = await home.content();
      expect(html.includes(internalPrefix) || html.includes(evidenceId) || html.includes(deductionId),
        "The resident page exposed an internal deposit reference or identifier.").toBe(false);
    }
  } finally {
    await Promise.all([recipientContext.close(), coResidentContext.close()]);
  }
});
