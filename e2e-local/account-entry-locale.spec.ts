import { createHmac, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";

const next = "/onboarding/organization";

async function identity() {
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  if (api.hostname !== "127.0.0.1" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Account language qualification requires its disposable loopback Auth instance.");
  }
  const admin = createClient(api.origin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const email = `auth-locale-${randomUUID()}@example.invalid`;
  const password = `local-original-${randomUUID()}`;
  const result = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (result.error || !result.data.user?.email_confirmed_at) throw new Error("Could not seed confirmed synthetic account.");
  return { admin, email, password };
}

test("English is the fallback and the verified operator keeps the existing sign-in destination", async ({ page, baseURL }) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const { email, password } = await identity();
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto(`/login?${new URLSearchParams({ next, lang: "fr-CA" })}`);
  const title = page.getByRole("heading", { name: "Sign in to Crecy", exact: true });
  await expect(title).toBeVisible();
  await expect(page.locator("div[lang]").filter({ has: title })).toHaveAttribute("lang", "en-US");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page.getByRole("heading", { name: "Reset your password", exact: true })).toBeVisible();
  const recovery = page.getByLabel("Email", { exact: true });
  await recovery.fill("invalid-email");
  await page.getByRole("button", { name: "Send reset link" }).press("Enter");
  await expect(recovery).toBeFocused();
  await expect(recovery).toHaveAccessibleDescription("Enter a valid email address.");
  await expect(recovery).toHaveValue("invalid-email");
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("next") === next && !url.searchParams.has("lang"));
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).press("Enter");
  await expect(page).toHaveURL(/\/onboarding\/organization$/);
});

test("Spanish guidance and a real local recovery credential complete without sending an email", async ({ page, baseURL }) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  await page.setViewportSize({ width: 320, height: 780 });
  const { admin, email } = await identity();
  await page.goto(`/login?${new URLSearchParams({ next })}`);
  await page.getByRole("link", { name: "Español", exact: true }).press("Enter");
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("lang") === "es-MX" && url.searchParams.get("next") === next);
  const title = page.getByRole("heading", { name: "Inicia sesión en Crecy", exact: true });
  await expect(title).toBeVisible();
  await expect(page.locator("div[lang]").filter({ has: title })).toHaveAttribute("lang", "es-MX");
  const workEmail = page.getByLabel("Correo de trabajo");
  await workEmail.fill("invalid-email");
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  await expect(page.locator(":focus")).toContainText("No pudimos iniciar tu sesión");
  await expect(workEmail).toHaveAccessibleDescription("Ingresa un correo electrónico válido.");
  await expect(workEmail).toHaveValue("invalid-email");
  await expect(page.getByLabel("Contraseña", { exact: true })).toHaveAccessibleDescription("Ingresa tu contraseña.");

  await page.getByRole("link", { name: "¿Olvidaste tu contraseña?" }).click();
  await expect(page.getByRole("heading", { name: "Restablece tu contraseña", exact: true })).toBeVisible();
  const recovery = page.getByLabel("Correo electrónico", { exact: true });
  await recovery.fill("invalid-email");
  await page.getByRole("button", { name: "Enviar enlace de recuperación" }).press("Enter");
  await expect(recovery).toBeFocused();
  await expect(recovery).toHaveAccessibleDescription("Ingresa un correo electrónico válido.");
  await expect(recovery).toHaveValue("invalid-email");
  await expect(page.getByRole("link", { name: "Volver al inicio de sesión" })).toHaveAttribute("href", `/login?${new URLSearchParams({ next, lang: "es-MX" })}`);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  const signup = "/onboarding/continue?intent=20000000-0000-4000-8000-000000000001&path=property_manager";
  await page.goto(`/auth/confirm?${new URLSearchParams({ type: "signup", token_hash: "invalid", lang: "es-MX", next: signup })}`);
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("auth_error") === "1"
    && url.searchParams.get("lang") === "es-MX" && url.searchParams.get("next") === signup && !url.searchParams.has("token_hash"));
  await expect(page.getByText("No pudimos verificar el enlace", { exact: true })).toBeVisible();
  const linkEmail = page.getByLabel("Correo electrónico", { exact: true });
  await linkEmail.fill("invalid-email");
  await page.getByRole("button", { name: "Enviarme un enlace de acceso", exact: true }).press("Enter");
  await expect(linkEmail).toBeFocused();
  await expect(linkEmail).toHaveAccessibleDescription(/Ingresa un correo electrónico válido/);

  // Issue the one-time synthetic credential directly in disposable Auth. The test does not use mail delivery.
  const minted = await admin.auth.admin.generateLink({ type: "recovery", email });
  const token = minted.data.properties?.hashed_token;
  const secret = process.env.CRECY_PASSWORD_RECOVERY_SECRET?.trim();
  if (!token || minted.error || !secret) throw new Error("Could not mint the local purpose-bound recovery fixture.");
  const proof = createHmac("sha256", secret).update("crecy/password-recovery/v1\0").update(token).digest("base64url");
  const query = new URLSearchParams({ type: "recovery", token_hash: token, recovery_proof: proof, lang: "es-MX" });
  const staged = await page.request.get(`/auth/confirm?${query}`, { maxRedirects: 0 });
  expect(staged.status()).toBe(307);
  expect(staged.headers()["referrer-policy"]).toBe("no-referrer");
  expect(staged.headers().location).toBe(`${baseURL}/reset-password?lang=es-MX`);
  await page.goto("/reset-password?lang=es-MX");
  await expect(page.getByRole("heading", { name: "Elige una contraseña nueva", exact: true })).toBeVisible();
  const flowId = await page.locator('input[name="flowId"]').inputValue();
  await page.getByRole("link", { name: "English", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Choose a new password", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Español", exact: true }).click();
  await expect(page.locator('input[name="flowId"]')).toHaveValue(flowId);
  expect(!page.url().includes(token) && !page.url().includes(proof)).toBe(true);

  const password = page.getByLabel("Contraseña nueva", { exact: true });
  const confirm = page.getByLabel("Confirma tu contraseña nueva", { exact: true });
  await password.fill("short");
  await confirm.fill("different");
  await page.getByRole("button", { name: "Actualizar contraseña", exact: true }).press("Enter");
  await expect(page.locator(":focus")).toContainText("Revisa los campos marcados.");
  await expect(password).toHaveAccessibleDescription("Usa al menos 10 caracteres.");
  await expect(confirm).toHaveAccessibleDescription("Las contraseñas no coinciden.");
  const updated = `local-updated-${randomUUID()}`;
  await password.fill(updated);
  await confirm.fill(updated);
  await page.getByRole("button", { name: "Actualizar contraseña", exact: true }).press("Enter");
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("password_reset") === "1" && url.searchParams.get("lang") === "es-MX");
  await expect(page.getByText("Contraseña actualizada", { exact: true })).toBeVisible();
  expect((await page.context().cookies()).some((cookie) => cookie.name === "crecy-recovery-local")).toBe(false);
  await page.getByLabel("Correo de trabajo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(updated);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  await expect(page).toHaveURL(new RegExp("/onboarding/organization|/app$"));
});
