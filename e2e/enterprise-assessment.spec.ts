import { expect, test } from "@playwright/test";

test("a 500+ portfolio can request an assessment and retry to the same receipt", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const attempts: string[] = [];
  const reference = "8ff21753-5568-45f7-858c-259bb825f677";
  await page.route("**/api/v1/enterprise-assessments", async (route) => {
    const request = route.request();
    expect(request.postDataJSON()).toMatchObject({
      companyName: "Example Property Management",
      contactName: "Example Contact",
      contactEmail: "assessment@example.invalid",
      regions: ["US"],
      unitRange: "500_to_999",
      propertyRange: "10_to_49",
      currentSystem: "property_software",
      needs: ["migration"],
    });
    attempts.push(request.headers()["idempotency-key"]);
    if (attempts.length === 1) return route.abort("connectionreset");
    return route.fulfill({ status: 201, json: { reference, receivedAt: "2026-12-04T00:00:00Z" } });
  });

  await page.goto("/pricing");
  await page.getByRole("link", { name: "Request an assessment", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Request an implementation assessment" })).toBeVisible();
  await page.getByLabel("Company name").fill("Example Property Management");
  await page.getByLabel("Contact name").fill("Example Contact");
  await page.getByLabel("Work email").fill("assessment@example.invalid");
  await page.getByLabel("Active units").selectOption("500_to_999");
  await page.getByLabel("Properties").selectOption("10_to_49");
  await page.getByLabel("United States", { exact: true }).check();
  await page.getByLabel("Current system").selectOption("property_software");
  await page.getByLabel("Portfolio and lease import").check();
  const submit = page.getByRole("button", { name: "Request assessment" });
  await submit.click();
  await expect(page.getByRole("alert").getByText(/couldn.t confirm receipt/)).toBeVisible();
  await expect(page.getByLabel("Work email")).toHaveValue("assessment@example.invalid");
  await submit.click();
  await expect(page.getByRole("heading", { name: "Assessment received" })).toBeVisible();
  await expect(page.getByText(reference, { exact: true })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(attempts[1]).toBe(attempts[0]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});
