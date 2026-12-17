import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { professionalSignupSignInPath } from "../src/lib/auth/entry-locale";
import { resolveOrganizationConsent } from "../src/lib/legal/registry";
import { signupIntentIdFrom, signupResumePath } from "../src/lib/marketing/acquisition";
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
  return { admin, email, password, actor: result.data.user.id };
}

function localSignupRows<T>(statement: string): T {
  const database = new URL(process.env.CRECY_AUTH_LOCALE_E2E_DB_URL!);
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || !database.port
    || database.pathname !== "/postgres" || database.search || database.hash) {
    throw new Error("Account language evidence requires its disposable loopback database.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  try {
    return JSON.parse(execFileSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
      encoding: "utf8", env, input: statement, timeout: 10_000, stdio: ["pipe", "pipe", "pipe"],
    })) as T;
  } catch {
    throw new Error("Could not verify the synthetic signup records in the disposable database.");
  }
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

test("an unpriced professional can sign in from Spanish signup and continue localized setup", async ({ page, baseURL }) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const { email, password } = await identity();
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto("/signup?lang=es-MX");
  const signIn = page.getByRole("link", { name: "Iniciar sesión", exact: true });
  await expect(signIn).toHaveAttribute("href", "/login?lang=es-MX");
  await page.getByLabel("¿Qué te gustaría administrar?").selectOption("property_manager");
  await signIn.press("Enter");
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("next") === professionalSignupSignInPath
    && url.searchParams.get("lang") === "es-MX");
  await page.getByLabel("Correo de trabajo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  await expect(page).toHaveURL(`${baseURL}/onboarding/organization?path=property_manager&lang=es-MX`);
  await expect(page.getByRole("heading", { name: "Crea tu espacio de trabajo", exact: true })).toBeVisible();
  await expect(page.getByLabel("Cómo administras las propiedades")).toHaveValue("property_manager");
  await expect(page.getByText(/Plan preferido/)).toHaveCount(0);
  const consent = page.getByRole("checkbox", { name: /Acepto los documentos/ });
  await expect(consent).not.toBeChecked();
  await expect(consent).toHaveAccessibleDescription("Los documentos enlazados están en inglés.");
  const legal = resolveOrganizationConsent({ requirePublished: true });
  if (!legal.ok) throw new Error("Could not resolve the current published legal binding.");
  await expect(page.locator('input[name="consentVersion"]')).toHaveValue(legal.binding.version);
});

test("an expired Spanish workspace bookmark requires an explicit pricing or unpriced choice", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const { admin, email, password, actor } = await identity();
  const preference = await admin.rpc("create_signup_pricing_intent", {
    p_actor_user_id: actor, p_customer_path: "property_manager", p_plan: "pro", p_price_book: "CA", p_billing_period: "annual",
  });
  const intent = signupIntentIdFrom(preference.data);
  if (preference.error || !intent || !signupIntentIdFrom(actor)) throw new Error("Could not prepare the exact disposable pricing intent.");

  const unpricedSetup = "/onboarding/organization?path=property_manager&lang=es-MX";
  const pricedBookmark = `/onboarding/organization?path=property_manager&intent=${intent}&lang=es-MX`;
  const workspaceName = page.getByLabel("Nombre del espacio de trabajo", { exact: true });
  const saveDraft = page.getByRole("button", { name: "Guarda el borrador", exact: true });
  const draftSaved = page.getByText("Borrador guardado. Puedes abrir esta configuración en otro dispositivo para continuar.", { exact: true });
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto(`/login?${new URLSearchParams({ next: unpricedSetup, lang: "es-MX" })}`);
  await page.getByLabel("Correo de trabajo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  await expect(page).toHaveURL(`${baseURL}${unpricedSetup}`);
  await workspaceName.fill("Synthetic unpriced setup");
  await saveDraft.press("Enter");
  await expect(draftSaved).toBeVisible();

  await page.goto(pricedBookmark);
  await expect(page.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
  await expect(workspaceName).toHaveValue("");
  await workspaceName.fill("Synthetic priced setup");
  await saveDraft.press("Enter");
  await expect(draftSaved).toBeVisible();

  // Advance only this disposable intent past its normal expiration threshold.
  const expired = localSignupRows<number>(`with expired as (
    update private.signup_pricing_intents set expires_at = now() - interval '1 second'
    where id = '${intent}'::uuid and actor_user_id = '${actor}'::uuid and organization_id is null returning id
  ) select to_jsonb(count(*)) from expired;`);
  expect(expired).toBe(1);

  await page.goto(pricedBookmark);
  await expect(page.getByRole("heading", { name: "Continúa la configuración de tu espacio de trabajo" })).toBeVisible();
  await expect(workspaceName).toHaveCount(0);
  await expect(saveDraft).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByText(/Plan preferido Pro|Synthetic (unpriced|priced) setup/)).toHaveCount(0);
  const review = page.getByRole("link", { name: "Consulta los precios", exact: true });
  await expect(review).toHaveAttribute("href", "/pricing?path=property_manager&lang=es-MX");
  await review.press("Enter");
  await expect(page).toHaveURL(`${baseURL}/pricing?path=property_manager&lang=es-MX`);
  await expect(page.getByRole("group", { name: "Lista de precios por país" })
    .getByRole("button", { name: "Estados Unidos", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("group", { name: "Periodo de facturación" })
    .getByRole("button", { name: "Mensual", exact: true })).toHaveAttribute("aria-pressed", "true");

  await page.goBack();
  await expect(page).toHaveURL(`${baseURL}${pricedBookmark}`);
  const create = page.getByRole("link", { name: "Crea un espacio de trabajo", exact: true });
  await expect(create).toHaveAccessibleDescription(/Tu plan preferido venció o no está disponible/);
  await expect(create).toHaveAttribute("href", unpricedSetup);
  await create.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${unpricedSetup}`);
  await expect(workspaceName).toHaveValue("Synthetic unpriced setup");
  await expect(page.getByLabel("Cómo administras las propiedades")).toHaveValue("property_manager");
  await expect(page.locator('input[name="signupIntentId"]')).toHaveCount(0);
  await expect(page.getByRole("checkbox")).not.toBeChecked();

  const readback = localSignupRows<{ drafts: unknown[]; workspaces: number; consents: number }>(`select jsonb_build_object(
    'drafts', (select jsonb_agg(jsonb_build_object('priced', signup_intent_id is not null,
      'name', fields->>'displayName', 'revision', revision) order by signup_intent_id nulls first)
      from private.organization_setup_drafts where actor_user_id = '${actor}'::uuid),
    'workspaces', (select count(*) from public.organizations where created_by = '${actor}'::uuid),
    'consents', (select count(*) from public.consent_records where user_id = '${actor}'::uuid and purpose_code = 'workspace_creation')
  );`);
  expect(readback).toEqual({
    drafts: [
      { priced: false, name: "Synthetic unpriced setup", revision: 1 },
      { priced: true, name: "Synthetic priced setup", revision: 1 },
    ],
    workspaces: 0, consents: 0,
  });
  await testInfo.attach("expired workspace bookmark recovery", { contentType: "application/json", body: JSON.stringify(readback) });
});

test("a local Spanish professional sign-in link preserves a returning operator's selected workspace", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const { admin, email, actor } = await identity();
  const nonce = randomUUID().slice(0, 8);
  const legal = resolveOrganizationConsent({ requirePublished: true });
  if (!legal.ok) throw new Error("Could not resolve the current published legal binding.");
  const workspaces: { slug: string; id: string }[] = [];
  for (const name of ["Original", "Selected"]) {
    const slug = `professional-sign-in-${name.toLowerCase()}-${nonce}`;
    const workspace = await admin.rpc("create_organization_as_actor", {
      p_actor_user_id: actor, p_display_name: `${name} synthetic workspace ${nonce}`, p_slug: slug,
      p_customer_path: "property_manager", p_headquarters_country_code: "US", p_default_locale: "en-US",
      p_default_time_zone: "America/New_York", p_terms_version: legal.binding.version, p_idempotency_key: randomUUID(),
    });
    if (workspace.error || !workspace.data?.organizationId) throw new Error("Could not prepare the exact local workspace fixture.");
    workspaces.push({ slug, id: String(workspace.data.organizationId) });
  }
  await page.goto("/signup?check_email=1&path=property_manager&lang=es-MX");
  await expect(page.getByRole("link", { name: "Iniciar sesión", exact: true })).toHaveAttribute(
    "href", `/login?${new URLSearchParams({ next: professionalSignupSignInPath, lang: "es-MX" })}`,
  );
  await page.getByRole("button", { name: "Solicitar un nuevo enlace", exact: true }).click();
  const destination = page.locator('input[name="next"]');
  await expect(destination).toHaveValue(professionalSignupSignInPath);
  const next = await destination.inputValue();
  const expired = new URLSearchParams({ type: "magiclink", token_hash: "invalid", next, lang: "es-MX" });
  await page.goto(`/auth/confirm?${expired}`);
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("next") === next
    && url.searchParams.get("auth_error") === "1" && !url.searchParams.has("token_hash"));
  await expect(page.getByText("Usa el correo electrónico que ingresaste al registrarte.", { exact: true })).toBeVisible();
  const followLocalLink = async () => {
    // Mint only inside disposable Auth. No transport sends a message.
    const minted = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const token = minted.data.properties?.hashed_token;
    if (minted.error || !token || minted.data.user?.id !== actor) throw new Error("Could not mint the exact local sign-in link.");
    const confirmation = new URLSearchParams({ type: "magiclink", token_hash: token, next, lang: "es-MX" });
    const response = await page.request.get(`/auth/confirm?${confirmation}`, { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    const continuation = `${baseURL}${professionalSignupSignInPath}&lang=es-MX`;
    expect(response.headers().location).toBe(continuation);
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    await page.goto(continuation);
    await expect(page).toHaveURL(`${baseURL}/app?lang=es-MX`);
  };

  await followLocalLink();
  await expect(page.getByTestId("organization-context-unselected")).toBeVisible();
  await page.getByTestId(`organization-choice-${workspaces[1].slug}`).click();
  const switcher = page.getByTestId("organization-switcher");
  await expect(switcher).toHaveAttribute("data-active-organization-id", workspaces[1].id);
  await followLocalLink();
  await expect(switcher).toHaveAttribute("data-active-organization-id", workspaces[1].id);

  await test.step("continue from a verified Canadian Pro preference to the selected workspace in Spanish", async () => {
    const preference = await admin.rpc("create_signup_pricing_intent", {
      p_actor_user_id: actor, p_customer_path: "property_manager", p_plan: "pro", p_price_book: "CA", p_billing_period: "annual",
    });
    const intent = signupIntentIdFrom(preference.data);
    if (preference.error || !intent) throw new Error("Could not prepare the exact professional pricing intent.");

    await page.goto(`${signupResumePath(intent, "property_manager")}&lang=es-MX`);
    await expect(page.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
    const openWorkspaces = page.getByRole("link", { name: "Abre tus espacios de trabajo", exact: true });
    await expect(openWorkspaces).toHaveAttribute("href", "/app?lang=es-MX");
    await openWorkspaces.press("Enter");
    await expect(page).toHaveURL(`${baseURL}/app?lang=es-MX`);
    const heading = page.getByRole("heading", { name: "Centro de operaciones", exact: true });
    await expect(heading).toBeVisible();
    const dashboard = heading.locator("xpath=ancestor::*[@lang][1]");
    await expect(dashboard).toHaveAttribute("lang", "es-MX");
    await expect(switcher).toHaveAttribute("data-active-organization-id", workspaces[1].id);
    await testInfo.attach("Spanish priced return to selected workspace", {
      contentType: "application/json",
      body: JSON.stringify({
        pricePreference: { plan: "pro", country: "CA", interval: "annual" },
        destination: page.url(),
        locale: await dashboard.getAttribute("lang"),
        selectedOrganizationId: await switcher.getAttribute("data-active-organization-id"),
      }),
    });
  });

  expect(await admin.from("organizations").select("id", { count: "exact", head: true }).eq("created_by", actor))
    .toMatchObject({ error: null, count: 2 });
});

test("a lost priced-workspace response resumes the exact created workspace after explicit selection", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const { admin, email, password, actor } = await identity();
  const nonce = randomUUID().slice(0, 12);
  const legal = resolveOrganizationConsent({ requirePublished: true });
  if (!legal.ok) throw new Error("Could not resolve the current published legal binding.");
  const existing = [];
  for (const label of ["first", "other"]) {
    const slug = `claimed-workspace-${label}-${nonce}`;
    const seeded = await admin.rpc("create_organization_as_actor", {
      p_actor_user_id: actor, p_display_name: `Synthetic ${label} workspace ${nonce}`, p_slug: slug,
      p_customer_path: "property_manager", p_headquarters_country_code: "US", p_default_locale: "en-US",
      p_default_time_zone: "America/New_York", p_terms_version: legal.binding.version, p_idempotency_key: randomUUID(),
    });
    if (seeded.error || !seeded.data?.organizationId) throw new Error("Could not prepare the two existing local workspaces.");
    existing.push({ slug, id: String(seeded.data.organizationId) });
  }
  const preference = await admin.rpc("create_signup_pricing_intent", {
    p_actor_user_id: actor, p_customer_path: "property_manager", p_plan: "pro", p_price_book: "CA", p_billing_period: "annual",
  });
  const intent = preference.data;
  if (preference.error || typeof intent !== "string") throw new Error("Could not prepare the exact workspace claim.");
  const continuation = `${signupResumePath(intent, "property_manager")}&lang=es-MX`;
  const organizationSetup = `/onboarding/organization?path=property_manager&intent=${intent}&lang=es-MX`;
  const createdSlug = `claimed-workspace-new-${nonce}`;

  await page.goto(`/login?${new URLSearchParams({ next: "/app", lang: "es-MX" })}`);
  await page.getByLabel("Correo de trabajo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  await page.getByTestId(`organization-choice-${existing[0].slug}`).click();
  await expect(page.getByTestId("organization-switcher")).toHaveAttribute("data-active-organization-id", existing[0].id);

  // Preserve the pre-submit cookie and Auth session independently of network interception.
  const recoveryContext = await browser.newContext({ baseURL, storageState: await page.context().storageState(), viewport: { width: 390, height: 844 } });
  try {
    await page.goto(continuation);
    await page.getByRole("link", { name: "Crea un espacio de trabajo separado", exact: true }).click();
    await expect(page).toHaveURL(`${baseURL}${organizationSetup}`);
    await page.getByLabel("Nombre del espacio de trabajo").fill("Synthetic claimed Canadian workspace");
    await page.getByLabel("Identificador del espacio de trabajo").fill(createdSlug);
    await expect(page.locator('input[name="consentVersion"]')).toHaveValue(legal.binding.version);
    await page.getByRole("checkbox", { name: /Acepto los documentos/ }).check();

    let forwardedStatus: number | undefined;
    const setupRequest = (url: URL) => url.pathname === "/onboarding/organization" && url.searchParams.get("intent") === intent;
    await page.route(setupRequest, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const server = await route.fetch({ maxRedirects: 0 });
      forwardedStatus = server.status();
      await route.abort("connectionreset");
    });
    const lost = page.waitForEvent("requestfailed", (request) => request.method() === "POST" && setupRequest(new URL(request.url())));
    await page.getByRole("button", { name: "Crea tu espacio de trabajo en Crecy", exact: true }).press("Enter");
    await lost;
    await page.unroute(setupRequest);
    expect([200, 303]).toContain(forwardedStatus);
    const created = await admin.from("organizations").select("id").eq("created_by", actor).eq("slug", createdSlug).single();
    if (created.error || !created.data?.id) throw new Error("The interrupted response did not commit the intended workspace.");
    const createdId = String(created.data.id);

    const recovery = await recoveryContext.newPage();
    const switcher = recovery.getByTestId("organization-switcher");
    await recovery.goto("/app");
    await expect(switcher).toHaveAttribute("data-active-organization-id", existing[0].id);
    await recovery.goto(continuation);
    await expect(recovery).toHaveURL(`${baseURL}${organizationSetup}`);
    await expect(recovery.getByRole("heading", { name: "Ya se creó un espacio de trabajo con este registro.", exact: true })).toBeVisible();
    await expect(recovery.getByRole("checkbox", { name: /Acepto los documentos/ })).toHaveCount(0);
    expect((await recoveryContext.cookies()).find(({ name }) => name === "crecy_active_organization")?.value).toBe(existing[0].id);
    await recovery.getByRole("button", { name: "Continúa al espacio de trabajo creado", exact: true }).press("Enter");
    await expect(recovery).toHaveURL(`${baseURL}/app?lang=es-MX`);
    await expect(switcher).toHaveAttribute("data-active-organization-id", createdId);
    await expect(recovery.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
    await recovery.getByRole("link", { name: "Configura el libro contable", exact: true }).click();
    await expect(recovery).toHaveURL(`${baseURL}/onboarding/entity?lang=es-MX`);
    await expect(recovery.locator('input[name="organizationId"]')).toHaveValue(createdId);
    await expect(recovery.getByLabel("Moneda funcional", { exact: true })).toHaveValue("CAD");
    await recovery.getByLabel("Nombre legal", { exact: true }).fill("Synthetic Claim Inc");
    await recovery.getByLabel("Nombre para mostrar", { exact: true }).fill("Synthetic Claim");
    await recovery.getByLabel("Nombre del libro contable", { exact: true }).fill("Synthetic Claim CAD Book");
    await recovery.getByRole("button", { name: "Crea la entidad y el libro", exact: true }).click();
    await expect(recovery).toHaveURL(`${baseURL}/onboarding/property?lang=es-MX`);

    const [organizations, receipts, oldBooks, oldProperties, newBooks] = await Promise.all([
      admin.from("organizations").select("id", { count: "exact", head: true }).eq("created_by", actor),
      admin.from("consent_records").select("legal_document_version,status").eq("user_id", actor)
        .eq("organization_id", createdId).eq("purpose_code", "workspace_creation"),
      admin.from("accounting_books").select("id", { count: "exact", head: true }).eq("organization_id", existing[0].id),
      admin.from("properties").select("id", { count: "exact", head: true }).eq("organization_id", existing[0].id),
      admin.from("accounting_books").select("functional_currency_code").eq("organization_id", createdId),
    ]);
    expect(organizations).toMatchObject({ error: null, count: 3 });
    expect(receipts).toMatchObject({ error: null, data: [{ legal_document_version: legal.binding.version, status: "granted" }] });
    expect(oldBooks).toMatchObject({ error: null, count: 0 });
    expect(oldProperties).toMatchObject({ error: null, count: 0 });
    expect(newBooks).toMatchObject({ error: null, data: [{ functional_currency_code: "CAD" }] });
    await testInfo.attach("priced workspace recovery", { contentType: "application/json", body: JSON.stringify({
      responseLost: true, originalWorkspacePreservedUntilExplicitResume: true, exactCreatedWorkspace: true,
      createdWorkspaces: 1, matchingConsentReceipts: receipts.data?.length, oldWorkspaceBooks: oldBooks.count,
      oldWorkspaceProperties: oldProperties.count, createdWorkspaceCurrency: newBooks.data?.[0]?.functional_currency_code,
    }, null, 2) });
  } finally {
    await recoveryContext.close();
  }
});

test("English manual property setup focuses the error summary at 1440px", async ({ page, baseURL }) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const { admin, email, password } = await identity();
  const slug = `english-property-focus-${randomUUID().slice(0, 8)}`;
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto(`/login?${new URLSearchParams({ next })}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).press("Enter");
  await expect(page).toHaveURL(`${baseURL}${next}`);
  await page.getByLabel("Workspace name").fill("Synthetic English property setup");
  await page.getByLabel("Workspace identifier").fill(slug);
  await page.locator('input[name="acceptedTerms"]').check();
  await page.getByRole("button", { name: "Create Crecy workspace", exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}/onboarding/entity`);
  await page.getByLabel("Legal name", { exact: true }).fill("Synthetic Property Management Inc");
  await page.getByLabel("Display name", { exact: true }).fill("Synthetic Property Management");
  await page.getByLabel("Accounting book name", { exact: true }).fill("Synthetic US book");
  await page.getByRole("button", { name: "Create entity and book", exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}/onboarding/property`);

  await page.getByRole("link", { name: "Add manually", exact: true }).press("Enter");
  const form = page.locator("#manual-property-setup");
  const propertyName = form.getByLabel("Property name", { exact: true });
  const street = form.getByLabel("Street address", { exact: true });
  const timeZone = form.getByLabel("Time zone", { exact: true });
  const selectedBook = form.getByLabel("Operating entity and accounting book", { exact: true });
  const bookId = await selectedBook.inputValue();
  expect(bookId).toMatch(/^[0-9a-f-]{36}$/);
  await propertyName.fill("Synthetic English property");
  await timeZone.selectOption("America/Chicago");
  await form.getByRole("button", { name: "Create property", exact: true }).press("Enter");
  const summary = form.getByRole("alert");
  await expect(summary).toBeFocused();
  await expect(summary).toContainText("Check the highlighted fields.");
  await expect(street).toHaveAttribute("aria-invalid", "true");
  await expect(street).toHaveAccessibleDescription("Enter the street address.");
  await expect(propertyName).toHaveValue("Synthetic English property");
  await expect(selectedBook).toHaveValue(bookId);
  await expect(timeZone).toHaveValue("America/Chicago");
  const workspace = await admin.from("organizations").select("id").eq("slug", slug).single();
  if (workspace.error || !workspace.data?.id) throw new Error("The synthetic workspace was not created.");
  expect(await admin.from("properties").select("id", { count: "exact", head: true }).eq("organization_id", workspace.data.id))
    .toMatchObject({ error: null, count: 0 });
});

test("Spanish recovery with a real local credential returns to the original priced setup", async ({ page, baseURL }) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  await page.setViewportSize({ width: 320, height: 780 });
  const { admin, email, actor } = await identity();
  const preference = await admin.rpc("create_signup_pricing_intent", {
    p_actor_user_id: actor, p_customer_path: "property_manager", p_plan: "pro", p_price_book: "CA", p_billing_period: "annual",
  });
  const intent = preference.data;
  if (preference.error || typeof intent !== "string") throw new Error("Could not prepare the exact local password recovery destination.");
  const recoveryNext = signupResumePath(intent, "property_manager");
  await page.goto(`/login?${new URLSearchParams({ next: recoveryNext })}`);
  await page.getByRole("link", { name: "Español", exact: true }).press("Enter");
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("lang") === "es-MX"
    && url.searchParams.get("next") === recoveryNext);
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
  await expect(page.locator('input[name="next"]')).toHaveValue(recoveryNext);
  const recovery = page.getByLabel("Correo electrónico", { exact: true });
  await recovery.fill("invalid-email");
  await page.getByRole("button", { name: "Enviar enlace de recuperación" }).press("Enter");
  await expect(recovery).toBeFocused();
  await expect(recovery).toHaveAccessibleDescription("Ingresa un correo electrónico válido.");
  await expect(recovery).toHaveValue("invalid-email");
  await expect(page.getByRole("link", { name: "Volver al inicio de sesión" })).toHaveAttribute("href",
    `/login?${new URLSearchParams({ next: recoveryNext, lang: "es-MX" })}`);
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
  const query = new URLSearchParams({ type: "recovery", token_hash: token, recovery_proof: proof, lang: "es-MX",
    next: `${recoveryNext}&org=${randomUUID()}&token_hash=discard` });
  const staged = await page.request.get(`/auth/confirm?${query}`, { maxRedirects: 0 });
  expect(staged.status()).toBe(307);
  expect(staged.headers()["referrer-policy"]).toBe("no-referrer");
  const reset = `/reset-password?${new URLSearchParams({ next: recoveryNext, lang: "es-MX" })}`;
  expect(staged.headers().location).toBe(`${baseURL}${reset}`);
  await page.goto(reset);
  await expect(page.getByRole("heading", { name: "Elige una contraseña nueva", exact: true })).toBeVisible();
  const flowId = await page.locator('input[name="flowId"]').inputValue();
  await page.getByRole("link", { name: "English", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Choose a new password", exact: true })).toBeVisible();
  await expect(page.locator('input[name="next"]')).toHaveValue(recoveryNext);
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
  await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("password_reset") === "1"
    && url.searchParams.get("lang") === "es-MX" && url.searchParams.get("next") === recoveryNext);
  await expect(page.getByText("Contraseña actualizada", { exact: true })).toBeVisible();
  expect((await page.context().cookies()).some((cookie) => cookie.name === "crecy-recovery-local")).toBe(false);
  await page.getByLabel("Correo de trabajo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(updated);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  await expect(page).toHaveURL(`${baseURL}/onboarding/organization?path=property_manager&intent=${intent}&lang=es-MX`);
  await expect(page.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
  await expect(page.getByText("Prueba de Growth · 30 días", { exact: true })).toBeVisible();
});

test("Spanish signup and cross-device setup reach a property in the selected accounting book", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const nonce = randomUUID();
  const email = `spanish-setup-${nonce}@example.invalid`;
  const password = `local-setup-${nonce}`;
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const admin = createClient(api.origin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const minted = await admin.auth.admin.generateLink({ type: "signup", email, password });
  const token = minted.data?.properties?.hashed_token;
  const actor = minted.data?.user?.id;
  if (minted.error || !token || !actor) throw new Error("Could not mint the disposable signup fixture.");
  const preference = await admin.rpc("create_signup_pricing_intent", {
    p_actor_user_id: actor, p_customer_path: "property_manager", p_plan: "pro", p_price_book: "CA", p_billing_period: "annual",
  });
  const intent = preference.data;
  if (preference.error || typeof intent !== "string") throw new Error("Could not bind the disposable pricing preference.");
  const resume = signupResumePath(intent, "property_manager");
  const setup = `/onboarding/organization?path=property_manager&intent=${intent}`;
  const workspaceName = `Espacio de prueba ${nonce.slice(0, 8)}`;
  const workspaceSlug = `spanish-setup-${nonce}`;
  const legal = resolveOrganizationConsent({ requirePublished: true });
  if (!legal.ok) throw new Error("The expected English workspace artifacts did not resolve.");

  const phone = await browser.newContext({ baseURL, viewport: { width: 320, height: 780 } });
  const desktop = await browser.newContext({ baseURL, viewport: { width: 1440, height: 920 } });
  const entityDevice = await browser.newContext({ baseURL, viewport: { width: 320, height: 780 } });
  const portfolioDevice = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const first = await phone.newPage();
    const confirmation = new URLSearchParams({ type: "signup", token_hash: token, next: resume, lang: "es-MX" });
    const redeemed = await first.request.get(`/auth/confirm?${confirmation}`, { maxRedirects: 0 });
    expect(redeemed.status()).toBe(307);
    expect(redeemed.headers().location).toBe(`${baseURL}${resume}&lang=es-MX`);
    expect(redeemed.headers()["referrer-policy"]).toBe("no-referrer");
    await first.goto(`${resume}&lang=es-MX`);
    await expect(first).toHaveURL(`${baseURL}${setup}&lang=es-MX`);
    await expect(first.getByRole("heading", { name: "Crea tu espacio de trabajo", exact: true })).toBeVisible();
    await expect(first.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
    await expect(first.getByText("Prueba de Growth · 30 días", { exact: true })).toBeVisible();
    const country = first.getByLabel("País de la oficina principal");
    const locale = first.getByLabel("Configuración regional del espacio de trabajo");
    const zone = first.getByLabel("Zona horaria", { exact: true });
    await expect(country).toHaveValue("CA");
    await expect(locale).toHaveValue("en-CA");
    await expect(zone).toHaveValue("America/Toronto");
    await expect.poll(() => first.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const name = first.getByLabel("Nombre del espacio de trabajo");
    await first.getByRole("button", { name: "Crea tu espacio de trabajo en Crecy" }).press("Enter");
    await expect(first.locator(":focus")).toContainText("Revisa los campos marcados.");
    await expect(name).toHaveAccessibleDescription("Escribe un nombre de hasta 160 caracteres.");
    await name.fill(workspaceName);
    await locale.selectOption("fr-CA");
    await zone.selectOption("America/Halifax");
    const identifier = first.getByLabel("Identificador del espacio de trabajo");
    const firstConsent = first.getByRole("checkbox", { name: /Acepto los documentos/ });
    await identifier.fill("invalid slug");
    await firstConsent.check();
    await first.getByRole("button", { name: "Crea tu espacio de trabajo en Crecy" }).press("Enter");
    await expect(first.locator(":focus")).toContainText("Revisa los campos marcados.");
    await expect(identifier).toHaveAccessibleDescription("Usa hasta 81 caracteres: letras minúsculas, números y guiones.");
    await expect(identifier).toHaveValue("invalid slug");
    await expect(name).toHaveValue(workspaceName);
    await expect(country).toHaveValue("CA");
    await expect(locale).toHaveValue("fr-CA");
    await expect(zone).toHaveValue("America/Halifax");
    await expect(firstConsent).not.toBeChecked();
    await identifier.fill(workspaceSlug);
    await firstConsent.check();
    await first.getByRole("button", { name: "Guarda el borrador" }).click();
    await expect(first.getByRole("status")).toContainText("Borrador guardado.");
    await expect(firstConsent).not.toBeChecked();
    expect(await admin.from("consent_records").select("organization_id", { count: "exact", head: true })
      .eq("user_id", actor).eq("purpose_code", "workspace_creation")).toMatchObject({ error: null, count: 0 });

    const second = await desktop.newPage();
    await second.goto(`${setup}&lang=es-MX`);
    await expect(second).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("lang") === "es-MX" && url.searchParams.get("next") === setup);
    await second.getByLabel("Correo de trabajo").fill(email);
    await second.getByLabel("Contraseña", { exact: true }).fill(password);
    await second.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
    await expect(second).toHaveURL(`${baseURL}${setup}&lang=es-MX`);
    await expect(second.getByLabel("Nombre del espacio de trabajo")).toHaveValue(workspaceName);
    await expect(second.getByLabel("Identificador del espacio de trabajo")).toHaveValue(workspaceSlug);
    await expect(second.getByLabel("Configuración regional del espacio de trabajo")).toHaveValue("fr-CA");
    await expect(second.getByLabel("País de la oficina principal")).toHaveValue("CA");
    await expect(second.getByLabel("Zona horaria", { exact: true })).toHaveValue("America/Halifax");
    const checkbox = second.getByRole("checkbox", { name: /Acepto los documentos/ });
    await expect(checkbox).not.toBeChecked();
    await expect(checkbox).toHaveAccessibleDescription("Los documentos enlazados están en inglés.");
    await expect(second.locator('input[name="consentVersion"]')).toHaveValue(legal.binding.version);
    for (const document of legal.binding.documents) {
      const link = second.getByTestId(`consent-link-${document.code}`);
      await expect(link).toHaveText(document.title);
      await expect(link).toHaveAttribute("href", document.route);
      await expect(link).toHaveAttribute("hreflang", "en-US");
      await expect(second.getByTestId("consent-statement")).toContainText(`v${document.version}, vigente desde ${document.effectiveDate}`);
    }
    await checkbox.check();
    await second.getByRole("button", { name: "Crea tu espacio de trabajo en Crecy" }).click();
    await expect(second).toHaveURL(`${baseURL}/onboarding/entity?lang=es-MX`);

    const receipt = await admin.from("consent_records").select("legal_document_version,locale,organization_id,evidence_hash,status")
      .eq("user_id", actor).eq("purpose_code", "workspace_creation").single();
    expect(receipt.error).toBeNull();
    expect(receipt.data).toMatchObject({ legal_document_version: legal.binding.version, locale: "fr-CA", status: "granted" });
    expect(receipt.data?.evidence_hash).toMatch(/^[0-9a-f]{64}$/);
    if (!receipt.data?.organization_id) throw new Error("No workspace was linked to the consent receipt.");
    const organization = await admin.from("organizations").select("display_name,slug,headquarters_country_code,default_locale,default_time_zone")
      .eq("id", receipt.data.organization_id).single();
    expect(organization.error).toBeNull();
    expect(organization.data).toEqual({ display_name: workspaceName, slug: workspaceSlug,
      headquarters_country_code: "CA", default_locale: "fr-CA", default_time_zone: "America/Halifax" });

    const entityTitle = second.getByRole("heading", { name: "Entidad operativa y libro contable", exact: true });
    await expect(entityTitle).toBeVisible();
    await expect(entityTitle.locator("xpath=ancestor::*[@lang][1]")).toHaveAttribute("lang", "es-MX");
    const operatingCountry = second.getByLabel("País", { exact: true });
    const currency = second.getByLabel("Moneda funcional", { exact: true });
    await expect(operatingCountry).toHaveValue("CA");
    await expect(currency).toHaveValue("CAD");
    await expect(currency).not.toBeEditable();
    const legalName = second.getByLabel("Nombre legal", { exact: true });
    const createBook = second.getByRole("button", { name: "Crea la entidad y el libro", exact: true });
    await createBook.press("Enter");
    await expect(second.locator(":focus")).toContainText("Revisa los campos marcados.");
    await expect(legalName).toHaveAccessibleDescription("Escribe el nombre legal con un máximo de 200 caracteres.");
    await legalName.fill("Synthetic Maple Management Inc");
    await second.getByLabel("Nombre para mostrar", { exact: true }).fill("Synthetic Maple");
    await second.getByLabel("Nombre del libro contable", { exact: true }).fill("Synthetic Ontario book");
    await second.getByRole("button", { name: "Guarda el borrador", exact: true }).click();
    await expect(second.getByRole("status").filter({ hasText: "Borrador guardado." })).toBeVisible();
    await second.reload();
    await expect(legalName).toHaveValue("Synthetic Maple Management Inc");
    await expect(currency).toHaveValue("CAD");
    await test.step("Resume the saved Spanish book draft after password sign-in on a fresh device", async () => {
      const returned = await entityDevice.newPage();
      const next = "/onboarding/entity";
      await returned.goto(`${next}?lang=es-MX&intent=${intent}&org=${randomUUID()}`);
      await expect(returned).toHaveURL(`${baseURL}/login?${new URLSearchParams({ next, lang: "es-MX" })}`);
      await returned.getByLabel("Correo de trabajo").fill(email);
      await returned.getByLabel("Contraseña", { exact: true }).fill(password);
      await returned.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
      await expect(returned).toHaveURL(`${baseURL}${next}?lang=es-MX`);
      await expect(returned.getByLabel("Nombre legal", { exact: true })).toHaveValue("Synthetic Maple Management Inc");
      await expect(returned.getByLabel("Nombre del libro contable", { exact: true })).toHaveValue("Synthetic Ontario book");
      await expect(returned.getByLabel("País", { exact: true })).toHaveValue("CA");
      await expect(returned.getByLabel("Moneda funcional", { exact: true })).toHaveValue("CAD");
      await expect(returned.locator('input[name="organizationId"]')).toHaveValue(receipt.data!.organization_id);
    });
    await createBook.click();
    const portfolioSetup = `${baseURL}/onboarding/property?lang=es-MX`;
    await expect(second).toHaveURL(portfolioSetup);
    const book = await admin.from("accounting_books").select("id,functional_currency_code")
      .eq("organization_id", receipt.data.organization_id).single();
    expect(book.error).toBeNull();
    expect(book.data).toMatchObject({ functional_currency_code: "CAD" });

    await second.setViewportSize({ width: 390, height: 844 });
    const portfolioTitle = second.getByRole("heading", { name: "Agrega propiedades a tu portafolio", exact: true });
    await expect(portfolioTitle.locator("xpath=ancestor::*[@lang][1]")).toHaveAttribute("lang", "es-MX");
    const manual = second.getByRole("link", { name: "Agrega manualmente", exact: true });
    const upload = second.getByRole("link", { name: "Importa el portafolio", exact: true });
    const later = second.getByRole("link", { name: "Continúa después", exact: true });
    const resumePortfolio = second.getByRole("link", { name: "Configura tu portafolio", exact: true });
    await expect.poll(() => second.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await manual.press("Enter");
    await expect(second).toHaveURL(`${portfolioSetup}#manual-property-setup`);
    const manualForm = second.locator("#manual-property-setup");
    await expect(manualForm.getByRole("heading", { name: "Agrega una propiedad manualmente" })).toBeVisible();
    await expect(manualForm.getByLabel("Entidad operativa y libro contable").locator("option:checked")).toHaveText(/Synthetic Ontario book · CAD/);
    await expect(second.getByText(/Verifica tu autenticador en la configuración de implementación/)).toBeVisible();
    await expect(second.getByRole("link", { name: "Abre la configuración de implementación asistida", exact: true }))
      .toHaveAttribute("href", "/settings/assisted-implementation");
    await upload.click();
    await expect(second).toHaveURL(`${baseURL}/app/imports/new?lang=es-MX`);
    await expect(second.getByRole("heading", { name: "Inicia la importación de una hoja de cálculo", exact: true })).toBeVisible();
    await second.goBack();
    await expect(portfolioTitle).toBeVisible();
    await later.press("Enter");
    await expect(second).toHaveURL(`${baseURL}/app?lang=es-MX`);
    await expect(resumePortfolio).toHaveAttribute("href", "/onboarding/property?lang=es-MX");
    await expect(second.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
    const [properties, imports] = await Promise.all([
      admin.from("properties").select("id", { count: "exact", head: true }).eq("organization_id", receipt.data.organization_id),
      admin.from("import_jobs").select("id", { count: "exact", head: true }).eq("organization_id", receipt.data.organization_id),
    ]);
    expect(properties).toMatchObject({ error: null, count: 0 });
    expect(imports).toMatchObject({ error: null, count: 0 });

    await resumePortfolio.press("Enter");
    await expect(second).toHaveURL(portfolioSetup);
    await second.setViewportSize({ width: 320, height: 780 });
    const propertyName = manualForm.getByLabel("Nombre de la propiedad");
    const street = manualForm.getByLabel("Calle y número");
    const propertyBook = manualForm.getByLabel("Entidad operativa y libro contable");
    const propertyTimeZone = manualForm.getByLabel("Zona horaria");
    const createProperty = manualForm.getByRole("button", { name: "Crea la propiedad", exact: true });
    await expect(manualForm.getByLabel("País")).toHaveValue("Canadá");
    await propertyName.fill("Synthetic Ontario Property");
    await propertyTimeZone.selectOption("America/Vancouver");
    await createProperty.press("Enter");
    const summary = manualForm.getByRole("alert");
    await expect(summary).toBeFocused();
    await expect(summary).toContainText("Revisa los campos marcados.");
    await expect(street).toHaveAttribute("aria-invalid", "true");
    await expect(street).toHaveAccessibleDescription("Escribe la calle y el número con un máximo de 200 caracteres.");
    await expect(propertyName).toHaveValue("Synthetic Ontario Property");
    await expect(propertyBook).toHaveValue(book.data!.id);
    await expect(propertyTimeZone).toHaveValue("America/Vancouver");
    await expect.poll(() => second.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await admin.from("properties").select("id", { count: "exact", head: true }).eq("organization_id", receipt.data.organization_id))
      .toMatchObject({ error: null, count: 0 });
    await street.fill("34 Synthetic Avenue");
    await manualForm.getByRole("button", { name: "Guarda el borrador de la propiedad", exact: true }).click();
    await expect(manualForm.getByRole("status")).toHaveText("Borrador guardado. Puedes continuar en otro dispositivo.");
    await test.step("Resume the saved Spanish property draft with a fresh local sign-in link", async () => {
      const returned = await portfolioDevice.newPage();
      const next = "/onboarding/property";
      await returned.goto(portfolioSetup);
      await expect(returned).toHaveURL(`${baseURL}/login?${new URLSearchParams({ next, lang: "es-MX" })}`);
      const confirmation = new URLSearchParams({ type: "magiclink", token_hash: "invalid", next, lang: "es-MX" });
      await returned.goto(`/auth/confirm?${confirmation}`);
      await expect(returned).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("next") === next
        && url.searchParams.get("lang") === "es-MX" && url.searchParams.get("auth_error") === "1" && !url.searchParams.has("token_hash"));

      // Mint a verified link through disposable Auth without using email transport.
      const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
      const token = link.data.properties?.hashed_token;
      if (link.error || !token || link.data.user?.id !== actor) throw new Error("Could not mint the exact local property draft link.");
      confirmation.set("token_hash", token);
      const redeemed = await returned.request.get(`/auth/confirm?${confirmation}`, { maxRedirects: 0 });
      expect(redeemed.status()).toBe(307);
      expect(redeemed.headers().location).toBe(portfolioSetup);
      expect(redeemed.headers()["referrer-policy"]).toBe("no-referrer");
      await returned.goto(portfolioSetup);
      const resumed = returned.locator("#manual-property-setup");
      await expect(resumed.getByLabel("Nombre de la propiedad")).toHaveValue("Synthetic Ontario Property");
      await expect(resumed.getByLabel("Calle y número")).toHaveValue("34 Synthetic Avenue");
      await expect(resumed.getByLabel("Zona horaria")).toHaveValue("America/Vancouver");
      await expect(resumed.getByLabel("Entidad operativa y libro contable")).toHaveValue(book.data!.id);
      await expect(resumed.locator('input[name="organizationId"]')).toHaveValue(receipt.data!.organization_id);
    });

    await later.press("Enter");
    await expect(second).toHaveURL(`${baseURL}/app?lang=es-MX`);
    await resumePortfolio.press("Enter");
    await expect(second).toHaveURL(portfolioSetup);
    await expect(propertyName).toHaveValue("Synthetic Ontario Property");
    await expect(street).toHaveValue("34 Synthetic Avenue");
    await expect(propertyBook).toHaveValue(book.data!.id);
    await expect(propertyTimeZone).toHaveValue("America/Vancouver");
    await createProperty.click();
    const organizationId = receipt.data.organization_id;
    const readManualProperty = () => localSignupRows<{
      propertyId: string; organizationId: string; accountingBookId: string; currency: string;
      propertyName: string; country: string; timeZone: string;
      properties: number; propertyCreateAudits: number; units: number; tenancies: number; charges: number;
      listings: number; invitations: number; notificationJobs: number;
    }>(`select jsonb_build_object('propertyId',p.id,'organizationId',p.organization_id,'accountingBookId',b.id,
      'currency',b.functional_currency_code,'propertyName',p.name,'country',p.country_code,'timeZone',p.time_zone,
      'properties',(select count(*) from public.properties x where x.organization_id=p.organization_id),
      'propertyCreateAudits',(select count(*) from audit.audit_events a where a.organization_id=p.organization_id
        and a.resource_id=p.id and a.actor_user_id='${actor}'::uuid and a.action_code='property.created'),
      'units',(select count(*) from public.units u where u.organization_id=p.organization_id),
      'tenancies',(select count(*) from public.tenancies t where t.organization_id=p.organization_id),
      'charges',(select count(*) from public.charges c where c.organization_id=p.organization_id),
      'listings',(select count(*) from public.rental_listings r where r.organization_id=p.organization_id),
      'invitations',(select count(*) from public.invitations i where i.organization_id=p.organization_id),
      'notificationJobs',(select count(*) from private.notification_jobs n where n.organization_id=p.organization_id))
      from public.properties p join public.accounting_books b on b.organization_id=p.organization_id and b.id=p.accounting_book_id
      where p.organization_id='${organizationId}'::uuid;`);
    await expect(second).toHaveURL((url) => url.pathname.startsWith("/app/properties/") && url.searchParams.get("fromSetup") === "1");
    const property = readManualProperty();
    expect(property).toMatchObject({ organizationId, accountingBookId: book.data?.id, propertyName: "Synthetic Ontario Property",
      currency: "CAD", country: "CA", timeZone: "America/Vancouver", properties: 1, propertyCreateAudits: 1,
      units: 0, tenancies: 0, charges: 0, listings: 0, invitations: 0, notificationJobs: 0 });
    await expect(second).toHaveURL(`${baseURL}/app/properties/${property.propertyId}?fromSetup=1&lang=es-MX`);
    await expect(second.getByRole("heading", { name: property.propertyName, exact: true })).toBeVisible();
    const continueSetup = second.getByRole("link", { name: "Continúa al centro de operaciones" });
    const commandCenter = `/app?propertyId=${property.propertyId}&lang=es-MX`;
    await expect(continueSetup).toHaveAttribute("href", commandCenter);
    await second.reload();
    await expect(continueSetup).toBeVisible();
    await continueSetup.press("Enter");
    await expect(second).toHaveURL(`${baseURL}${commandCenter}`);
    const heading = second.getByRole("heading", { name: "Centro de operaciones", exact: true });
    await expect(heading.locator("xpath=ancestor::*[@lang][1]")).toHaveAttribute("lang", "es-MX");
    await expect(second.getByTestId("organization-switcher")).toHaveAttribute("data-active-organization-id", organizationId);
    const scope = second.getByRole("region", { name: "Filtros del centro de operaciones" });
    await expect(scope.getByLabel("Propiedad", { exact: true })).toHaveValue(property.propertyId);
    await expect(scope.getByLabel("Propiedad", { exact: true }).locator("option:checked")).toHaveText(`${property.propertyName} · CAD`);
    const ownershipScope = new URLSearchParams({ setupWorkspace: organizationId, setupProperty: property.propertyId, lang: "es-MX" });
    await expect(second.getByRole("link", { name: "Abre la configuración de propietarios (en inglés)" }))
      .toHaveAttribute("href", `/app/owners?${ownershipScope}`);
    expect(readManualProperty()).toEqual(property);
    await testInfo.attach("Spanish manual property setup handoff", {
      contentType: "application/json",
      body: JSON.stringify({ ...property, locale: "es-MX", activeWorkspacePreserved: true,
        exactGuidedOwnershipLink: true, handoffReadOnly: true }),
    });
    await testInfo.attach("Spanish workspace consent and draft readback", {
      contentType: "application/json",
      body: JSON.stringify({ organizationId: receipt.data.organization_id, consentVersion: receipt.data.legal_document_version,
        evidenceHash: receipt.data.evidence_hash, consentStatus: receipt.data.status, workspaceLocale: receipt.data.locale,
        reviewLocale: "es-MX", linkedDocumentLocale: "en-US", crossDeviceDraftConfirmed: true, exactAccountingBookConfirmed: true }),
    });
  } finally {
    await phone.close();
    await desktop.close();
    await entityDevice.close();
    await portfolioDevice.close();
  }
});
