import { expect, test } from "@playwright/test";

const intent = "20000000-0000-4000-8000-000000000001";
const resume = `/onboarding/continue?intent=${intent}&path=property_manager`;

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
