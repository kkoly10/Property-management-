import { expect, test } from "@playwright/test";

const intent = "20000000-0000-4000-8000-000000000001";
const resume = `/onboarding/continue?intent=${intent}&path=property_manager`;

for (const width of [320, 1440]) {
  test(`${width}px signup errors preserve nonsecret inputs and support keyboard correction`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto("/signup");
    const path = page.getByRole("combobox", { name: "What would you like to manage?" });
    await path.selectOption("property_manager");
    const email = page.getByRole("textbox", { name: "Work email" });
    const password = page.getByLabel("Password", { exact: true });
    await email.fill("invalid-email");
    await password.fill("short");
    await page.getByRole("button", { name: "Show password" }).focus();
    await page.keyboard.press("Enter");
    await expect(password).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Hide password" }).press("Enter");
    await expect(password).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Create account" }).press("Enter");

    await expect(page.locator(":focus")).toContainText("We could not create your account");
    await expect(path).toHaveValue("property_manager");
    await expect(email).toHaveValue("invalid-email");
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toHaveAccessibleDescription("Enter a valid email address.");
    await expect(password).toHaveAttribute("autocomplete", "new-password");
    await expect(password).toHaveValue("");
    await expect(password).toHaveAttribute("aria-invalid", "true");
    await expect(password).toHaveAttribute("aria-describedby", "signup-password-hint signup-password-error");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(1);
  });

  test(`${width}px password and link sign-in retain nonsecret email across validation`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto("/login");
    const email = page.locator("#email");
    const password = page.getByLabel("Password", { exact: true });
    await email.fill("invalid-email");
    await page.getByRole("button", { name: "Sign in", exact: true }).press("Enter");

    await expect(page.locator(":focus")).toContainText("We could not sign you in");
    await expect(email).toHaveValue("invalid-email");
    await expect(email).toHaveAccessibleDescription("Enter a valid email address.");
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(password).toHaveAccessibleDescription("Enter your password.");
    await expect(password).toHaveAttribute("autocomplete", "current-password");
    await page.getByRole("button", { name: "Email me a sign-in link instead" }).press("Enter");

    const linkEmail = page.getByRole("textbox", { name: "Email", exact: true });
    await expect(linkEmail).toHaveValue("invalid-email");
    await page.getByRole("button", { name: "Email me a sign-in link", exact: true }).press("Enter");
    await expect(linkEmail).toBeFocused();
    await expect(linkEmail).toHaveValue("invalid-email");
    await expect(linkEmail).toHaveAttribute("aria-invalid", "true");
    await expect(linkEmail).toHaveAccessibleDescription(/Enter a valid email address\./);
    await page.getByRole("button", { name: "Sign in with a password instead" }).press("Enter");
    await expect(email).toHaveValue("invalid-email");
    await expect(password).toHaveValue("");
  });
}

test("forgot-password validation keeps the email and focuses its associated error", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/forgot-password");
  const email = page.getByRole("textbox", { name: "Email", exact: true });
  await email.fill("invalid-email");
  await page.getByRole("button", { name: "Send reset link" }).press("Enter");
  await expect(email).toBeFocused();
  await expect(email).toHaveValue("invalid-email");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription("Enter a valid email address.");
});

test("mobile signup recovery keeps its destination and focuses the email input", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(`/signup?check_email=1&path=property_manager&plan=pro&country=CA&period=annual&intent=${intent}`);
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create account" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", `/login?next=${encodeURIComponent(resume)}`);
  await page.getByRole("button", { name: "Request a fresh link" }).focus();
  await page.keyboard.press("Enter");

  const email = page.getByRole("textbox", { name: "Email address" });
  await expect(email).toBeFocused();
  await expect(page.locator('input[name="next"]')).toHaveValue(resume);
  await email.fill("invalid-email");
  await page.getByRole("button", { name: "Request a fresh link" }).click();
  // Invalid input stops at validation before the existing mail provider flow.
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await expect(email).toBeFocused();
  await expect(email).toHaveValue("invalid-email");
  await expect(email).toHaveAttribute("aria-describedby", "resend-email-error");
});

test("a failed confirmation returns to the existing link request with signup intent", async ({ page }) => {
  // A malformed token is rejected before any provider call.
  await page.goto(`/auth/confirm?type=signup&token_hash=invalid&next=${encodeURIComponent(resume)}`);
  await expect(page).toHaveURL(/\/login\?auth_error=1/);
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await expect(page.locator('input[name="next"]')).toHaveValue(resume);
  expect(page.url()).not.toContain("token_hash");
});
