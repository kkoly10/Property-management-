import { test, expect, type Page } from "@playwright/test";

// Connected-mode E2E — lease activation leg (browser run 2 of the deep sequence).
// Assumes an operator with an org + property, plus a seeded active unit and a
// scanned-clean signed-lease document (cleaned by the real scan worker, out of
// band). Drives the real `activate_existing_lease` command through the UI wizard.
//
// Self-skips unless the connection env + seeded operator are provided.
const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;
const PROPERTY_ID = process.env.E2E_PROPERTY_ID;
const ACTIVATION_UNIT_ID = process.env.E2E_ACTIVATION_UNIT_ID;
const ACTIVATION_DOCUMENT_ID = process.env.E2E_ACTIVATION_DOCUMENT_ID;
const ACTIVATION_VERSION_ID = process.env.E2E_ACTIVATION_DOCUMENT_VERSION_ID;
const CONFIGURED = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && EMAIL && PASSWORD);
test.skip(!CONFIGURED, "Set the connected env to run this leg.");

const propertyDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: process.env.E2E_PROPERTY_TIME_ZONE ?? "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).formatToParts(new Date());
const today = ["year", "month", "day"].map((part) => propertyDate.find((piece) => piece.type === part)?.value).join("-");

async function selectSignedVersion(page: Page) {
  const selector = page.locator("#signed-document");
  const download = page.getByRole("link", { name: "Download selected PDF", exact: true });
  await expect(selector).toBeEnabled();

  if (ACTIVATION_VERSION_ID) {
    await selector.selectOption(ACTIVATION_VERSION_ID);
    await expect(selector).toHaveValue(ACTIVATION_VERSION_ID);
  } else if (ACTIVATION_DOCUMENT_ID) {
    // A previously provisioned fixture may only name the document. Follow the wizard's
    // scoped options and identify the version by the exact selected PDF link.
    const options = selector.locator('option[value]:not([value=""])');
    await expect(options.first()).toBeAttached();
    const versionIds = await options.evaluateAll((choices: HTMLOptionElement[]) => choices.map((option) => option.value));
    for (const versionId of versionIds) {
      await selector.selectOption(versionId);
      await expect(download).toHaveAttribute("href", new RegExp(`/download\\?versionId=${versionId}$`));
      const href = await download.getAttribute("href");
      if (href?.startsWith(`/api/v1/documents/${ACTIVATION_DOCUMENT_ID}/download?`)) break;
    }
  } else {
    await selector.selectOption({ index: 1 });
  }

  const versionId = await selector.inputValue();
  const optionLabel = (await selector.locator("option:checked").innerText()).trim();
  const href = await download.getAttribute("href");
  const documentId = href?.match(/^\/api\/v1\/documents\/([^/]+)\/download\?versionId=/)?.[1];
  expect(documentId, "The selected option should identify a downloadable signed PDF.").toBeTruthy();
  await expect(download).toHaveAttribute("href", `/api/v1/documents/${ACTIVATION_DOCUMENT_ID ?? documentId}/download?versionId=${versionId}`);
  return { documentId, versionId, optionLabel };
}

test("operator activates an existing lease through the wizard", async ({ page }) => {
  await page.goto("/login?next=%2Fapp%2Fleases%2Frecord");
  await page.locator("#email").fill(EMAIL!);
  await page.locator("#password").fill(PASSWORD!);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/app\/leases\/record/, { timeout: 30_000 });

  // 01 · Home — the seeded property/unit populate the selects (index 0 is the placeholder).
  await page.locator("#lease-property").selectOption(PROPERTY_ID ?? { index: 1 });
  await page.locator("#lease-unit").selectOption(ACTIVATION_UNIT_ID ?? { index: 1 });

  // 02 · Household — member 1 is the primary contact by default.
  await page.locator("#household-name").fill("Rivera household");
  await page.locator("#first-primary").fill("Riley");
  await page.locator("#last-primary").fill("Rivera");

  // 03 · Lease terms + the scanned-clean signed document.
  await page.locator("#start-date").fill(today);
  await page.locator("#rent-amount").fill("1500.00");
  const signed = await selectSignedVersion(page);

  // 04 · Activate — set the first recurring charge to today, then Review -> Confirm.
  await page.locator("#first-charge").fill(today);
  await page.getByRole("button", { name: "Review tenancy", exact: true }).click();
  await expect(page.getByText("Final review", { exact: true })).toBeVisible();
  const reviewedDocument = page.locator("dl > div").filter({ has: page.getByText("Signed PDF", { exact: true }) });
  await expect(reviewedDocument.locator("dd")).toHaveText(signed.optionLabel);
  const [activation] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/tenancies/activate-existing-lease"
      && response.request().method() === "POST"),
    page.getByRole("button", { name: "Confirm and activate tenancy", exact: true }).click(),
  ]);
  expect(activation.request().postDataJSON()).toMatchObject({
    lease: { signedDocumentId: signed.documentId, signedDocumentVersionId: signed.versionId },
  });
  expect(activation.status()).toBe(201);
  const receipt = await activation.json();
  expect(receipt).toMatchObject({ signedDocumentVersionId: signed.versionId, tenancyId: expect.any(String) });

  await expect(page.getByText(/Tenancy activated/i)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Rivera household", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Invite residents" })).toHaveAttribute("href", `/app/residents?tenancy=${receipt.tenancyId}`);
});
