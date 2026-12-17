import { expect, test } from "@playwright/test";

test("workspace geography suggests regional settings while an explicit locale stays independent", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/onboarding/organization");

  const country = page.getByLabel("Headquarters country");
  const locale = page.getByLabel("Workspace locale");
  const timeZone = page.getByLabel("Time zone", { exact: true });
  await expect(country).toHaveValue("US");
  await expect(locale).toHaveValue("en-US");
  await expect(timeZone).toHaveValue("America/New_York");
  await expect(locale).toHaveAccessibleDescription(/Setup and account language is separate/);

  await country.selectOption("CA");
  await expect(locale).toHaveValue("en-CA");
  await expect(timeZone).toHaveValue("America/Toronto");
  await timeZone.selectOption("America/Halifax");
  await country.selectOption("MX");
  await expect(locale).toHaveValue("es-MX");
  await expect(timeZone).toHaveValue("America/Mexico_City");
  await expect(timeZone.locator('option[value="America/Halifax"]')).toHaveCount(0);
  await expect(locale.locator('option[value="es-MX"]')).toHaveAttribute("lang", "es-MX");
  await locale.selectOption("fr-CA");
  await expect(locale.locator('option[value="fr-CA"]')).toHaveAttribute("lang", "fr-CA");
  await expect(country).toHaveValue("MX");
  await expect(timeZone).toHaveValue("America/Mexico_City");
  await country.selectOption("US");
  await expect(locale).toHaveValue("fr-CA");
  await expect(timeZone).toHaveValue("America/New_York");
  await timeZone.selectOption("Pacific/Honolulu");
  const acceptance = page.getByRole("checkbox", { name: /I agree to/ });
  await acceptance.check();
  // Leave the workspace name empty so validation stops before any Auth or database call.
  await page.getByRole("button", { name: "Create Crecy workspace" }).press("Enter");
  await expect(page.getByText("Check the highlighted fields.")).toBeVisible();
  await expect(country).toHaveValue("US");
  await expect(locale).toHaveValue("fr-CA");
  await expect(timeZone).toHaveValue("Pacific/Honolulu");
  await expect(acceptance).not.toBeChecked();
});

test("functional currency uses the entity’s operating country", async ({ page }) => {
  await page.goto("/onboarding/entity");
  const country = page.getByLabel("Country", { exact: true });
  const currency = page.getByLabel("Functional currency");
  for (const [choice, expected] of [["US", "USD"], ["CA", "CAD"], ["MX", "MXN"]]) {
    await country.selectOption(choice);
    await expect(currency).toHaveValue(expected);
    await expect(currency).not.toBeEditable();
  }
  await page.getByRole("button", { name: "Create entity and book" }).press("Enter");
  await expect(page.getByText("Open setup from your selected workspace.")).toBeVisible();
  await expect(country).toHaveValue("MX");
  await expect(currency).toHaveValue("MXN");
});

test("setup progress follows the selected presentation language and current step", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/onboarding/entity?lang=es-MX");
  const spanish = page.getByRole("complementary", { name: "Avance de la configuración" });
  await expect(spanish).toHaveAttribute("lang", "es-MX");
  await expect(spanish.locator('[aria-current="step"]')).toContainText("Entidad y libro");

  await page.goto("/onboarding/property?lang=es-MX");
  await expect(spanish.locator('[aria-current="step"]')).toContainText("Primera propiedad");

  await page.goto("/onboarding/organization?path=self_managing&lang=es-MX");
  await expect(spanish.getByRole("listitem")).toHaveCount(1);
  await expect(spanish.locator('[aria-current="step"]')).toContainText("Espacio para rentas");

  await page.goto("/onboarding/organization?path=self_managing&path=property_manager&lang=es-MX");
  await expect(spanish.getByRole("listitem")).toHaveCount(3);
  await expect(spanish.locator('[aria-current="step"]')).toContainText("Espacio de trabajo");

  await page.goto("/onboarding/organization?lang=es-MX&lang=en-US");
  const english = page.getByRole("complementary", { name: "Setup progress" });
  await expect(english).toHaveAttribute("lang", "en-US");
  await expect(english.locator('[aria-current="step"]')).toContainText("Workspace");
});
