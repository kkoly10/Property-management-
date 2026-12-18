import { expect, test } from "@playwright/test";
import { findLegalDocumentByRoute } from "../src/lib/legal/registry";

const intent = "20000000-0000-4000-8000-000000000001";
const resume = `/onboarding/continue?intent=${intent}&path=property_manager`;

const signupLegalReview = [
  {
    language: "Mexican Spanish", width: 320, search: "&lang=es-MX", roles: "¿Qué te gustaría administrar?",
    email: "Correo de trabajo", password: "Contraseña", terms: "Términos para operadores (en inglés)",
    privacy: "Aviso de privacidad (en inglés)", review: "Cada documento se abre en una pestaña nueva.",
  },
  {
    language: "English", width: 1440, search: "", roles: "What would you like to manage?", email: "Work email", password: "Password",
    terms: "Operator Terms", privacy: "Privacy Notice", review: "Each document opens in a new tab.",
  },
];

for (const entry of signupLegalReview) {
  test(`${entry.width}px ${entry.language} signup preserves the form while reviewing canonical legal documents`, async ({ page }) => {
    await page.setViewportSize({ width: entry.width, height: 850 });
    await page.goto(`/signup?plan=pro&country=CA&period=annual${entry.search}`);
    const signup = page.url();
    const workspace = page.getByRole("combobox", { name: entry.roles });
    await workspace.selectOption("property_manager");
    const email = page.getByRole("textbox", { name: entry.email, exact: true });
    const password = page.getByLabel(entry.password, { exact: true });
    await email.fill("operator@example.invalid");
    await password.fill("offline-signup-fixture");
    await expect(page.getByText(entry.review, { exact: true })).toBeVisible();

    for (const { name, route } of [
      { name: entry.terms, route: "/legal/operator-terms" }, { name: entry.privacy, route: "/legal/privacy-notice" },
    ]) {
      const artifact = findLegalDocumentByRoute(route);
      if (!artifact || artifact.state !== "published") throw new Error("Expected a published signup artifact.");
      const link = page.getByRole("link", { name, exact: true });
      await expect(link).toHaveAttribute("href", route);
      await expect(link).toHaveAccessibleDescription(entry.review);
      if (entry.search) await expect(link).toHaveAttribute("hreflang", "en");
      const [review] = await Promise.all([page.context().waitForEvent("page"), link.press("Enter")]);
      try {
        await expect(review).toHaveURL(new URL(route, signup).href);
        await expect(review.getByRole("heading", { name: artifact.title, exact: true })).toBeVisible();
        await expect(review.getByTestId("legal-content-hash")).toContainText(artifact.contentHash);
        expect(await review.evaluate(() => ({ hasOpener: window.opener !== null, referrer: document.referrer })))
          .toEqual({ hasOpener: false, referrer: "" });
      } finally {
        await review.close();
      }
      await expect(page).toHaveURL(signup);
      await expect(workspace).toHaveValue("property_manager");
      await expect(email).toHaveValue("operator@example.invalid");
      await expect(password).toHaveValue("offline-signup-fixture");
      await expect(password).toHaveAttribute("type", "password");
      await expect(page.locator('input[name="plan"]')).toHaveValue("pro");
      await expect(page.locator('input[name="country"]')).toHaveValue("CA");
      await expect(page.locator('input[name="period"]')).toHaveValue("annual");
    }
  });
}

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
    await page.getByRole("button", { name: "Show password" }).press("Enter");
    await page.getByRole("button", { name: "Create account" }).press("Enter");

    await expect(page.locator(":focus")).toContainText("We could not create your account");
    await expect(path).toHaveValue("property_manager");
    await expect(email).toHaveValue("invalid-email");
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toHaveAccessibleDescription("Enter a valid email address.");
    await expect(password).toHaveAttribute("autocomplete", "new-password");
    await expect(password).toHaveValue("");
    await expect(password).toHaveAttribute("type", "password");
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
    await expect(linkEmail).toBeFocused();
    await expect(linkEmail).toHaveValue("invalid-email");
    await page.getByRole("button", { name: "Email me a sign-in link", exact: true }).press("Enter");
    await expect(linkEmail).toBeFocused();
    await expect(linkEmail).toHaveValue("invalid-email");
    await expect(linkEmail).toHaveAttribute("aria-invalid", "true");
    await expect(linkEmail).toHaveAccessibleDescription(/Enter a valid email address\./);
    await page.getByRole("button", { name: "Sign in with a password instead" }).press("Enter");
    await expect(email).toBeFocused();
    await expect(email).toHaveValue("invalid-email");
    await expect(password).toHaveValue("");
  });
}

test("320px Spanish sign-in keeps keyboard focus and opens Spanish signup", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto(`/login?${new URLSearchParams({ next: resume, lang: "es-MX" })}`);
  const passwordEmail = page.getByRole("textbox", { name: "Correo de trabajo" });
  await passwordEmail.fill("fixture@example.invalid");
  await page.getByRole("button", { name: "Usar un enlace de acceso por correo", exact: true }).press("Enter");

  const linkEmail = page.getByRole("textbox", { name: "Correo electrónico", exact: true });
  await expect(linkEmail).toBeFocused();
  await expect(linkEmail).toHaveValue("fixture@example.invalid");
  await expect(page.locator('input[name="next"]')).toHaveValue(resume);
  await page.getByRole("button", { name: "Usar mi contraseña para iniciar sesión", exact: true }).press("Enter");
  await expect(passwordEmail).toBeFocused();
  await expect(passwordEmail).toHaveValue("fixture@example.invalid");

  await page.getByRole("link", { name: "Iniciar una prueba", exact: true }).press("Enter");
  await expect(page).toHaveURL((url) => url.pathname + url.search === "/signup?lang=es-MX");
  await expect(page.getByRole("heading", { name: "Crea tu cuenta de Crecy", exact: true })).toBeVisible();
});

test("320px Spanish signup keeps the selected workspace and remasks a revealed password after validation", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto("/signup?lang=es-MX");
  const path = page.getByRole("combobox", { name: "¿Qué te gustaría administrar?" });
  await path.selectOption("property_manager");
  const email = page.getByRole("textbox", { name: "Correo de trabajo" });
  const password = page.getByLabel("Contraseña", { exact: true });
  await email.fill("invalid-email");
  await password.fill("short");
  await page.getByRole("button", { name: "Mostrar contraseña" }).press("Enter");
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Crear cuenta" }).press("Enter");

  await expect(page.locator(":focus")).toContainText("No pudimos crear tu cuenta");
  await expect(path).toHaveValue("property_manager");
  await expect(email).toHaveValue("invalid-email");
  await expect(email).toHaveAccessibleDescription("Ingresa un correo electrónico válido.");
  await expect(password).toHaveAttribute("autocomplete", "new-password");
  await expect(password).toHaveValue("");
  await expect(password).toHaveAttribute("type", "password");
});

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

test("320px failed unpriced verification opens the fresh-link form and preserves the setup destination", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  for (const [type, next] of [["signup", "/onboarding/landlord"], ["magiclink", "/onboarding/organization"]]) {
    const query = new URLSearchParams({ type, token_hash: "invalid", next, lang: "es-MX" });
    await page.goto(`/auth/confirm?${query}`);
    await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("auth_error") === "1"
      && url.searchParams.get("signup_retry") === "1" && url.searchParams.get("lang") === "es-MX" && !url.searchParams.has("token_hash"));
    await expect(page.getByText("Usa el correo electrónico que ingresaste al registrarte.", { exact: true })).toBeVisible();
    await expect(page.locator('input[name="next"]')).toHaveValue(next);
    await page.getByRole("link", { name: "English", exact: true }).press("Enter");
    await expect(page.getByText("Use the address you entered at signup.", { exact: true })).toBeVisible();
    await expect(page.locator('input[name="next"]')).toHaveValue(next);
    await page.getByRole("link", { name: "Español", exact: true }).press("Enter");
    const email = page.getByRole("textbox", { name: "Correo electrónico", exact: true });
    await email.fill("invalid-email");
    // Invalid input stops at validation before the existing sign-in link action can mint a credential.
    await page.getByRole("button", { name: "Enviarme un enlace de acceso", exact: true }).press("Enter");
    await expect(email).toBeFocused();
    await expect(email).toHaveAccessibleDescription(/Ingresa un correo electrónico válido/);
    await expect(page.locator('input[name="next"]')).toHaveValue(next);
  }
});

test("Mexican Spanish signup keeps the price preference and labels the English legal documents", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/signup?path=self_managing&plan=pro&country=MX&period=annual");
  await page.getByRole("link", { name: "Español", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Crea tu cuenta de arrendador" })).toBeVisible();
  await expect(page.getByText("Pro · México", { exact: true })).toBeVisible();
  await expect(page.getByText("MX$17,990 MXN / año · Tu plan preferido para después de la prueba")).toBeVisible();
  const terms = page.getByRole("link", { name: "Términos para operadores (en inglés)" });
  await expect(terms).toHaveAttribute("href", "/legal/operator-terms");
  await expect(terms).toHaveAttribute("hreflang", "en");
  await expect(page.getByRole("link", { name: "Aviso de privacidad (en inglés)" })).toHaveAttribute("href", "/legal/privacy-notice");
  await expect(page.getByRole("link", { name: "Iniciar sesión", exact: true }))
    .toHaveAttribute("href", "/login?next=%2Fonboarding%2Flandlord&lang=es-MX");
  await expect(page.locator('input[name="plan"]')).toHaveValue("pro");
  await expect(page.locator('input[name="country"]')).toHaveValue("MX");
  await expect(page.locator('input[name="period"]')).toHaveValue("annual");
  const email = page.getByRole("textbox", { name: "Correo electrónico", exact: true });
  const password = page.getByLabel("Contraseña", { exact: true });
  await email.fill("invalid-email");
  await password.fill("short");
  await page.getByRole("button", { name: "Crear cuenta" }).press("Enter");
  await expect(page.locator(":focus")).toContainText("No pudimos crear tu cuenta");
  await expect(email).toHaveAccessibleDescription("Ingresa un correo electrónico válido.");
  await expect(password).toHaveValue("");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
});

test("Mexican Spanish check-email carries only the typed continuation into recovery", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const storageKey = "crecy-signup-masked-email";
  const originalMask = "o•••@original.example.invalid";
  const replacementEmail = "new-address@replacement.example.invalid";
  const replacementMask = "n•••@replacement.example.invalid";
  await page.addInitScript(({ key, mask }) => {
    if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, mask);
  }, { key: storageKey, mask: originalMask });
  const path = `/signup?check_email=1&path=property_manager&plan=pro&country=CA&period=annual&intent=${intent}&auth_error=1`;
  await page.goto(`${path}&email=private%40example.invalid&token_hash=ignore&next=%2Fapp`);
  await page.getByRole("link", { name: "Español", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname + url.search === `${path}&lang=es-MX`);
  await expect(page.getByRole("heading", { name: "Revisa tu correo electrónico" })).toBeVisible();
  await expect(page.getByText(originalMask, { exact: false })).toBeVisible();
  await expect(page.getByText("No pudimos verificar el enlace")).toBeVisible();
  await expect(page.getByRole("link", { name: "Iniciar sesión", exact: true }))
    .toHaveAttribute("href", `/login?next=${encodeURIComponent(resume)}&lang=es-MX`);
  await expect(page.getByRole("link", { name: "Usar otro correo electrónico" }))
    .toHaveAttribute("href", "/signup?path=property_manager&plan=pro&country=CA&period=annual&lang=es-MX");
  // English is explicit, so the remembered Spanish choice (crecy_lang) is forgotten rather than restored.
  await expect(page.getByRole("link", { name: "English", exact: true })).toHaveAttribute("href", `${path}&lang=en-US`);
  await page.getByRole("button", { name: "Solicitar un nuevo enlace" }).click();
  const email = page.getByRole("textbox", { name: "Dirección de correo electrónico" });
  await expect(email).toBeFocused();
  await expect(page.locator('input[name="next"]')).toHaveValue(resume);
  await email.fill("invalid-email");
  await page.getByRole("button", { name: "Solicitar un nuevo enlace" }).press("Enter");
  await expect(email).toHaveAccessibleDescription("Ingresa un correo electrónico válido.");
  await expect(email).toBeFocused();
  await expect(page.getByText(originalMask, { exact: false })).toBeVisible();

  await email.fill(replacementEmail);
  await page.getByRole("button", { name: "Solicitar un nuevo enlace" }).press("Enter");
  const confirmation = page.getByRole("status").filter({ hasText: "Si ese correo está asociado con una cuenta de Crecy" });
  await expect(confirmation).toBeFocused();
  await expect(page.getByText(replacementMask, { exact: false })).toBeVisible();
  await expect(page.getByText(originalMask, { exact: false })).toHaveCount(0);
  await expect(page.locator('input[name="next"]')).toHaveValue(resume);
  await expect(page).toHaveURL((url) => url.pathname + url.search === `${path}&lang=es-MX`);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), storageKey)).toBe(replacementMask);

  await page.getByRole("link", { name: "English", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname + url.search === `${path}&lang=en-US`);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByText(`If a Crecy link is available for ${replacementMask}`, { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in", exact: true }))
    .toHaveAttribute("href", `/login?next=${encodeURIComponent(resume)}`);
});

test("Spanish signup can review the same Canadian annual prices and choose another plan with the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto(`/signup?check_email=1&path=property_manager&plan=pro&country=CA&period=annual&intent=${intent}&lang=es-MX&token_hash=discard`);
  await page.getByRole("link", { name: "Cambiar de plan", exact: true }).press("Enter");
  await expect(page).toHaveURL((url) => url.pathname + url.search === "/pricing?country=CA&period=annual&path=property_manager&lang=es-MX");
  const countries = page.getByRole("group", { name: "Lista de precios por país" });
  const billing = page.getByRole("group", { name: "Periodo de facturación" });
  await expect(countries.getByRole("button", { name: "Canadá", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(billing.getByRole("button", { name: "Anual", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("C$190", { exact: true })).toBeVisible();
  await expect(page.getByText("/ año", { exact: true })).toHaveCount(4);
  await page.getByRole("link", { name: "Comenzar con Starter", exact: true }).press("Enter");
  await expect(page).toHaveURL((url) => url.pathname + url.search === "/signup?path=property_manager&plan=starter&country=CA&period=annual&lang=es-MX");
  await expect(page.getByText("Starter · Canadá", { exact: true })).toBeVisible();
  await expect(page.locator('input[name="customerPath"]')).toHaveValue("property_manager");
  await expect(page.locator('input[name="period"]')).toHaveValue("annual");
  await expect(page.getByRole("link", { name: "Términos para operadores (en inglés)" })).toHaveAttribute("href", "/legal/operator-terms");
});

test("Spanish pricing recovery from a stale setup link keeps the landlord path for a new selection", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto(`/onboarding/continue?intent=${intent}&path=self_managing&lang=es-MX&plan=pro&country=MX&period=annual`);
  await expect(page.getByText(/Este enlace no pudo recuperar tu plan preferido/)).toBeVisible();
  await page.getByRole("link", { name: "Consulta los precios", exact: true }).press("Enter");
  await expect(page).toHaveURL((url) => url.pathname + url.search === "/pricing?path=self_managing&lang=es-MX");
  const countries = page.getByRole("group", { name: "Lista de precios por país" });
  const billing = page.getByRole("group", { name: "Periodo de facturación" });
  await expect(countries.getByRole("button", { name: "Estados Unidos", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(billing.getByRole("button", { name: "Mensual", exact: true })).toHaveAttribute("aria-pressed", "true");
  await countries.getByRole("button", { name: "Canadá", exact: true }).press("Enter");
  await billing.getByRole("button", { name: "Anual", exact: true }).press("Enter");
  await expect(page.getByText("C$190", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Comenzar con Starter", exact: true }).press("Enter");

  await expect(page).toHaveURL((url) => url.pathname + url.search === "/signup?path=self_managing&plan=starter&country=CA&period=annual&lang=es-MX");
  await expect(page.getByRole("heading", { name: "Crea tu cuenta de arrendador" })).toBeVisible();
  await expect(page.getByText("Starter · Canadá", { exact: true })).toBeVisible();
  await expect(page.getByText(/C\$190 CAD \/ año · Tu plan preferido para después de la prueba/)).toBeVisible();
});
