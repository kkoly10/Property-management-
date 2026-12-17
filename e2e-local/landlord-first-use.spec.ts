import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const databaseUrl = process.env.CRECY_LANDLORD_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";

function databaseRead(sql: string): unknown {
  if (new URL(databaseUrl).hostname !== "127.0.0.1"
    || new URL(apiOrigin).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Landlord browser fixtures require the selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("PG")) delete env[name];
  }
  return JSON.parse(execFileSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", databaseUrl, "-c", sql], {
    encoding: "utf8", env, timeout: 10_000, stdio: ["ignore", "pipe", "pipe"],
  }));
}

function assertNarrow(page: Page) {
  return expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
}

test("a confirmed landlord resumes private setup on another mobile browser without publishing or starting tenancy", async ({ browser, baseURL }, testInfo) => {
  expect(new URL(baseURL!).origin).toBe("http://127.0.0.1:3227");
  expect(databaseRead("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const nonce = randomUUID().slice(0, 12);
  const email = `landlord-first-use-${nonce}@example.invalid`;
  const password = `local-fixture-${randomUUID()}`;
  const workspaceName = `Landlord setup fixture ${nonce}`;
  const slug = `local-rentals-${nonce}`;
  const spaceName = "Basement apartment fixture";
  const address = "21 Synthetic Crescent";
  const admin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const seeded = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (seeded.error || !seeded.data.user?.email_confirmed_at) throw new Error("Could not seed the confirmed local landlord identity.");
  const actor = seeded.data.user.id;
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);

  const firstBrowser = await browser.newContext({ viewport: { width: 320, height: 740 }, baseURL });
  const secondBrowser = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const first = await firstBrowser.newPage();
  const second = await secondBrowser.newPage();
  async function signIn(page: Page) {
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(/\/onboarding\/organization\?path=self_managing/, { timeout: 30_000 });
  }

  try {
    await test.step("start the landlord journey and save workspace inputs at 320px", async () => {
      await first.goto("/landlords");
      await first.getByRole("link", { name: "Set up my rental" }).first().click();
      await expect(first.getByRole("heading", { name: "Create your landlord account" })).toBeVisible();
      await first.getByRole("link", { name: "Sign in", exact: true }).click();
      await signIn(first);
      await expect(first.locator("#customerPath")).toHaveValue("self_managing");
      await first.getByLabel("Workspace name").fill(workspaceName);
      await first.getByLabel("Workspace identifier").fill(slug);
      await first.locator("#headquartersCountryCode").selectOption("CA");
      await expect(first.locator("#defaultLocale")).toHaveValue("en-CA");
      await expect(first.locator("#defaultTimeZone")).toHaveValue("America/Toronto");
      await assertNarrow(first);
      await first.getByRole("button", { name: "Save workspace draft" }).click();
      await expect(first.getByRole("status").filter({ hasText: "Draft saved" })).toBeVisible();
    });

    await test.step("sign in on a separate 390px context and explicitly accept workspace terms", async () => {
      await second.goto("/login?next=%2Fonboarding%2Flandlord");
      await signIn(second);
      await expect(second.getByLabel("Workspace name")).toHaveValue(workspaceName);
      await expect(second.getByLabel("Workspace identifier")).toHaveValue(slug);
      await expect(second.locator("#headquartersCountryCode")).toHaveValue("CA");
      await expect(second.locator('input[name="acceptedTerms"]')).not.toBeChecked();
      await second.locator('input[name="acceptedTerms"]').check();
      await second.getByRole("button", { name: "Create Crecy workspace" }).click();
      await expect(second).toHaveURL(/\/app\/rentals\/new$/);
      await expect(second.getByRole("heading", { name: "Tell us about your rental" })).toBeVisible();
      await assertNarrow(second);
    });

    await test.step("save the landlord's first goal and a partial private rental", async () => {
      await second.locator("#first-action").selectOption("find_renter");
      await second.getByLabel("Street address").fill(address);
      await second.getByLabel("City", { exact: true }).fill("Toronto");
      await second.getByLabel("State or province").fill("ON");
      await second.getByLabel("Postal code").fill("M5V 3L9");
      await second.getByLabel("Your full legal name or business name").fill("Local Synthetic Operator");
      await second.getByLabel("Rental name, such as Basement apartment").fill(spaceName);
      await second.getByRole("button", { name: "Save rental draft" }).click();
      await expect(second.getByRole("status").filter({ hasText: "Rental draft saved" })).toBeVisible();
      await second.screenshot({ path: testInfo.outputPath("390px-saved-rental-draft.png"), fullPage: true });
    });

    let unitId = "";
    await test.step("resume on the original 320px browser and review before creating private inventory", async () => {
      await first.goto("/app/rentals/new");
      await expect(first.locator("#first-action")).toHaveValue("find_renter");
      await expect(first.getByLabel("Street address")).toHaveValue(address);
      await expect(first.getByLabel("Country", { exact: true })).toHaveValue("CA");
      await expect(first.getByLabel("Property time zone")).toHaveValue("America/Toronto");
      await expect(first.getByLabel("Rental name, such as Basement apartment")).toHaveValue(spaceName);
      for (const space of ["entrance", "kitchen", "bathroom", "laundry"]) {
        await first.getByLabel(`${space} access`).selectOption(space === "laundry" ? "shared" : "private");
      }
      await first.getByRole("button", { name: "Review rental setup" }).click();
      await expect(first.getByRole("heading", { name: "Review before creating" })).toBeVisible();
      await assertNarrow(first);
      await first.screenshot({ path: testInfo.outputPath("320px-private-rental-review.png"), fullPage: true });
      const created = first.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/v1/homeowner-rentals" && response.request().method() === "POST");
      await first.getByRole("button", { name: "Create my rental" }).click();
      const response = await created;
      expect(response.status()).toBe(201);
      const receipt = await response.json();
      unitId = receipt.unitId;
      expect(unitId).toMatch(/^[0-9a-f-]{36}$/);
      expect(receipt.firstAction).toBe("find_renter");
      await expect(first).toHaveURL(new RegExp(`/app/rentals/${unitId}/listing$`));
      await expect(first.getByRole("heading", { name: /Find a renter/ })).toBeVisible();
      await first.goto(`/app/rentals/${unitId}`);
      await expect(first.getByRole("heading", { name: "Prepare your rental listing" })).toBeVisible();
      await expect(first.getByRole("link", { name: "Create shareable listing" })).toBeVisible();
    });

    await test.step("verify the scoped database receipt and absence of unsolicited effects", async () => {
      const readback = databaseRead(`
        select jsonb_build_object(
          'workspacePath', o.customer_path,
          'locale', o.default_locale,
          'confirmedOwner', exists (
            select 1 from public.organization_memberships m join auth.users a on a.id=m.user_id
            where m.organization_id=o.id and m.user_id='${actor}' and m.role_code='org_owner'
              and m.status='active' and a.email_confirmed_at is not null
          ),
          'propertyCountry', p.country_code,
          'propertyTimeZone', p.time_zone,
          'currency', b.functional_currency_code,
          'rentalName', u.unit_code,
          'rentalDraftConsumed', exists (
            select 1 from private.inventory_setup_drafts d where d.organization_id=o.id and d.actor_user_id='${actor}'
              and d.form_kind='rental' and d.receipt->>'unitId'=u.id::text and d.receipt->>'firstAction'='find_renter' and d.fields='{}'::jsonb
          ),
          'signedConsent', (select count(*) from public.consent_records c where c.organization_id=o.id
            and c.user_id='${actor}' and c.status='granted' and c.legal_document_version like 'operator_terms@%privacy_notice@%'),
          'rentalAudit', (select count(*) from audit.audit_events a where a.organization_id=o.id
            and a.actor_user_id='${actor}' and a.resource_id=u.id and a.action_code='homeowner_rental.created'),
          'properties', (select count(*) from public.properties p2 where p2.organization_id=o.id),
          'units', (select count(*) from public.units u2 where u2.organization_id=o.id),
          'listings', (select count(*) from public.rental_listings l where l.organization_id=o.id),
          'tenancies', (select count(*) from public.tenancies t where t.organization_id=o.id),
          'charges', (select count(*) from public.charges c where c.organization_id=o.id),
          'chargeSchedules', (select count(*) from public.charge_schedules s where s.organization_id=o.id),
          'payments', (select count(*) from public.payments p2 where p2.organization_id=o.id),
          'invitations', (select count(*) from public.invitations i where i.organization_id=o.id),
          'notificationJobs', (select count(*) from private.notification_jobs n where n.organization_id=o.id)
        )
        from public.organizations o join public.units u on u.organization_id=o.id and u.id='${unitId}'
        join public.properties p on p.organization_id=o.id and p.id=u.property_id
        join public.accounting_books b on b.organization_id=o.id and b.id=p.accounting_book_id
        where o.slug='${slug}';
      `);
      expect(readback).toMatchObject({
        workspacePath: "self_managing", locale: "en-CA", confirmedOwner: true, propertyCountry: "CA",
        propertyTimeZone: "America/Toronto", currency: "CAD", rentalName: spaceName, rentalDraftConsumed: true,
        signedConsent: 1, rentalAudit: 1, properties: 1, units: 1, listings: 0, tenancies: 0, charges: 0,
        chargeSchedules: 0, payments: 0, invitations: 0, notificationJobs: 0,
      });
      const evidencePath = testInfo.outputPath("landlord-db-readback.json");
      await writeFile(evidencePath, `${JSON.stringify(readback, null, 2)}\n`);
      await testInfo.attach("native landlord readback", { path: evidencePath, contentType: "application/json" });
    });
  } finally {
    await firstBrowser.close();
    await secondBrowser.close();
  }
});

const spanishFirstActions = [
  { action: "existing_renter", title: "Spanish private rental setup restores the chosen action and a Canadian draft on another device", next: "Abre la configuración para agregar al inquilino que ya tienes.",
    step: "setup", heading: "Registra una renta con contrato firmado", returnLabel: "Agrega al inquilino que ya tienes" },
  { action: "find_renter", title: "Spanish landlord resumes private setup and saves an unpublished first listing", next: "Abre el editor para preparar el anuncio.",
    step: "listing", heading: "Prepara un anuncio para tu renta", returnLabel: "Prepara un anuncio para compartir" },
  { action: "later", title: "Spanish landlord keeps the explicit prepare-for-later choice after opening the saved rental", next: "Abre el registro privado de la renta.",
    step: null, heading: "Renta preparada para después", returnLabel: null },
] as const;

for (const journey of spanishFirstActions) test(journey.title, async ({ browser, baseURL, request }, testInfo) => {
  expect(new URL(baseURL!).origin).toBe("http://127.0.0.1:3227");
  expect(databaseRead("select to_json(current_setting('server_version')); ")).toMatch(/^17\./);
  const nonce = randomUUID().slice(0, 12);
  const email = `landlord-spanish-${nonce}@example.invalid`;
  const password = `local-fixture-${randomUUID()}`;
  const admin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const signup = await admin.auth.admin.generateLink({ type: "signup", email, password });
  const credential = signup.data?.properties?.hashed_token;
  const actor = signup.data?.user?.id;
  if (signup.error || !credential || !actor) throw new Error("Could not mint a disposable landlord signup credential.");
  const setupPath = "/app/rentals/new";
  const rentalPath = `${setupPath}?lang=es-MX`;
  const firstBrowser = await browser.newContext({ viewport: { width: 320, height: 740 }, baseURL });
  const secondBrowser = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const first = await firstBrowser.newPage();
  const second = await secondBrowser.newPage();
  try {
    const confirmation = new URLSearchParams({ type: "signup", token_hash: credential, next: "/onboarding/landlord", lang: "es-MX" });
    const verified = await first.request.get(`/auth/confirm?${confirmation}`, { maxRedirects: 0 });
    expect(verified.status()).toBe(307);
    expect(verified.headers().location).toBe(`${baseURL}/onboarding/landlord?lang=es-MX`);
    await first.goto("/onboarding/landlord?lang=es-MX");
    await expect(first.getByRole("heading", { name: "Crea tu espacio de trabajo de rentas" })).toBeVisible();
    const progress = first.getByRole("complementary", { name: "Avance de la configuración" });
    await expect(progress.getByRole("listitem")).toHaveCount(1);
    await expect(progress.locator('[aria-current="step"]')).toContainText("Espacio para rentas");
    await first.getByLabel("Nombre del espacio de trabajo", { exact: true }).fill(`Mis rentas de prueba ${nonce}`);
    await first.locator("#headquartersCountryCode").selectOption("CA");
    await first.locator("#defaultLocale").selectOption("fr-CA");
    await first.getByRole("checkbox", { name: /Acepto los documentos/ }).check();
    await first.getByRole("button", { name: "Crea tu espacio de trabajo en Crecy" }).click();
    await expect(first).toHaveURL(`${baseURL}${rentalPath}`);

    await first.goto("/onboarding/entity?lang=es-MX");
    const entityPage = new URL(first.url());
    const resumeRental = first.getByRole("link", { name: "Configura tu renta", exact: true });
    await expect(resumeRental).toHaveAttribute("href", rentalPath);
    await resumeRental.click();
    await expect(first).toHaveURL(`${baseURL}${rentalPath}`);
    const heading = first.getByRole("heading", { name: "Cuéntanos sobre tu renta", exact: true });
    const rentalLanguage = heading.locator("xpath=ancestor::*[@lang][1]");
    await expect(rentalLanguage).toHaveAttribute("lang", "es-MX");
    const rentalPage = new URL(first.url());
    await testInfo.attach("landlord-first-rental-language-entry", { contentType: "application/json", body: JSON.stringify({
      sourcePath: entityPage.pathname + entityPage.search, targetPath: rentalPage.pathname + rentalPage.search,
      locale: await rentalLanguage.getAttribute("lang"), viewportWidth: first.viewportSize()?.width,
    }) });
    const goal = first.getByLabel("¿Qué quieres hacer después de agregar esta renta?");
    await expect(goal).toHaveValue("");
    await expect(goal.locator("option")).toHaveText(["Elige un siguiente paso (opcional)", "Prepararla para después",
      "Agregar un inquilino que ya tengo", "Preparar un anuncio para encontrar un inquilino"]);
    await expect(first.getByLabel("País", { exact: true })).toHaveValue("CA");
    await expect(first.getByLabel("Zona horaria de la propiedad")).toHaveValue("America/Toronto");
    const review = first.getByRole("button", { name: "Revisa la configuración de la renta" });
    await review.press("Enter");
    await expect(first.locator(":focus")).toHaveText("Revisa el campo «Calle y número».");
    await expect(first.getByLabel("Calle y número")).toHaveAccessibleDescription("Revisa el campo «Calle y número».");
    await goal.selectOption(journey.action);
    const space = "Departamento de prueba";
    for (const [label, value] of [
      ["Calle y número", "34 Synthetic Crescent"], ["Ciudad", "Toronto"], ["Estado o provincia", "ON"],
      ["Código postal", "M5V 3L9"], ["Tu nombre legal completo o razón social", "Local Synthetic Operator"],
      ["Nombre de la renta, por ejemplo Departamento en sótano", space],
    ]) await first.getByLabel(label, { exact: true }).fill(value);
    for (const label of ["Acceso a la entrada", "Acceso a la cocina", "Acceso al baño", "Acceso al área de lavado"]) {
      await first.getByLabel(label, { exact: true }).selectOption("private");
    }
    await assertNarrow(first);
    await first.getByRole("button", { name: "Guarda el borrador de la renta" }).click();
    await expect(first.getByRole("status")).toContainText("Borrador de la renta guardado.");

    await second.goto(rentalPath);
    const login = new URLSearchParams({ next: setupPath, lang: "es-MX" });
    await expect(second).toHaveURL(`${baseURL}/login?${login}`);
    await second.getByLabel("Correo de trabajo").fill(email);
    await second.getByLabel("Contraseña", { exact: true }).fill(password);
    await second.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
    await expect(second).toHaveURL(`${baseURL}${rentalPath}`);
    await expect(second.getByLabel("¿Qué quieres hacer después de agregar esta renta?")).toHaveValue(journey.action);
    await expect(second.getByLabel("Nombre de la renta, por ejemplo Departamento en sótano")).toHaveValue(space);
    await expect(second.getByLabel("País", { exact: true })).toHaveValue("CA");
    await expect(second.getByLabel("Calle y número", { exact: true })).toHaveValue("34 Synthetic Crescent");
    await expect(second.getByLabel("Zona horaria de la propiedad")).toHaveValue("America/Toronto");
    await second.getByRole("button", { name: "Revisa la configuración de la renta" }).click();
    await expect(second.getByRole("heading", { name: "Revisa los datos antes de crear la renta" })).toBeVisible();
    await expect(second.getByText(journey.next)).toBeVisible();
    await assertNarrow(second);
    const created = second.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/homeowner-rentals" && response.request().method() === "POST");
    await second.getByRole("button", { name: "Crea mi renta", exact: true }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    expect(response.request().headers()["x-crecy-setup-revision"]).toBe("1");
    expect(response.request().headers()["x-crecy-first-action"]).toBe(journey.action);
    const result = await response.json();
    expect(result.unitId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.firstAction).toBe(journey.action);
    const exactRental = `/app/rentals/${result.unitId}`;
    const rentalHref = `${exactRental}?lang=es-MX`;
    const firstActionPath = journey.step ? `${exactRental}/${journey.step}?lang=es-MX` : rentalHref;
    await expect(second).toHaveURL(`${baseURL}${firstActionPath}`);
    const actionHeading = second.getByRole("heading", { name: journey.heading, exact: true });
    await expect(actionHeading).toBeVisible();
    await expect(actionHeading.locator("xpath=ancestor::*[@lang][1]")).toHaveAttribute("lang", "es-MX");
    if (journey.step) await expect(second.getByRole("button", { name: "Guarda el borrador", exact: true })).toBeEnabled();
    if (journey.action === "existing_renter") {
      await expect(second.getByRole("button", { name: "Carga la versión guardada", exact: true })).toBeEnabled();
      await expect(second.getByLabel("Monto de la renta (CAD)", { exact: true })).toBeVisible();
    } else if (journey.action === "find_renter") {
      await expect(second.getByLabel("Título del anuncio", { exact: true })).toHaveValue(space);
      await expect(second.getByLabel("Renta mensual (CAD)", { exact: true })).toBeVisible();
      await expect(second.getByRole("button", { name: "Publica el enlace para compartir", exact: true })).toHaveCount(0);
    }
    await assertNarrow(second);
    if (journey.step) await second.getByRole("link", { name: "Volver a mi renta", exact: true }).click();
    await expect(second).toHaveURL(`${baseURL}${rentalHref}`);
    await expect(second.getByRole("heading", { name: space, exact: true })).toBeVisible();
    await expect(second.getByRole("heading", { name: "Espacios privados y compartidos", exact: true })).toBeVisible();
    await expect(second.getByText("Área de lavado", { exact: true })).toBeVisible();
    await expect(second.getByText("Privado", { exact: true })).toHaveCount(4);
    const activity = second.getByRole("region", { name: "Actividad de la renta", exact: true });
    await expect(activity.getByText("Aquí aparecerán las preguntas verificadas, las visitas, las solicitudes y las novedades de firma.", { exact: true })).toBeVisible();
    if (journey.returnLabel) {
      await expect(second.getByRole("link", { name: journey.returnLabel, exact: true })).toHaveAttribute("href", firstActionPath);
    } else {
      const existing = second.getByRole("link", { name: "Agrega al inquilino que ya tienes", exact: true });
      const listing = second.getByRole("link", { name: "Prepara un anuncio para compartir", exact: true });
      await expect(existing).toHaveAttribute("href", `${exactRental}/setup?lang=es-MX`);
      await expect(listing).toHaveAttribute("href", `${exactRental}/listing?lang=es-MX`);
      await expect(existing).not.toHaveClass(/(?:^|\s)bg-primary(?:\s|$)/);
      await expect(listing).not.toHaveClass(/(?:^|\s)bg-primary(?:\s|$)/);
    }
    const optional = second.getByRole("region", { name: "Configuración opcional de la renta", exact: true });
    await expect(optional.getByText("No hay una conexión de pagos registrada para la entidad operativa de esta renta.", { exact: true })).toBeVisible();
    await expect(optional.getByRole("link", { name: "Abre la configuración de pagos", exact: true })).toHaveAttribute("href", "/settings/payments");
    const preferencesHref = `/settings/notifications?${new URLSearchParams({ returnTo: rentalHref, lang: "es-MX" })}`;
    const preferencesLink = optional.getByRole("link", { name: "Revisa tus preferencias", exact: true });
    await expect(preferencesLink).toHaveAttribute("href", preferencesHref);
    await expect(optional.getByText("Registra un contrato para esta renta antes de abrir su inspección de entrada.", { exact: true })).toBeVisible();
    await expect(optional.getByRole("link", { name: "Revisa el registro de inspecciones", exact: true })).toHaveCount(0);
    await assertNarrow(second);
    await second.reload();
    await expect(optional.getByText("Tu cuenta usa las preferencias de notificación predeterminadas.", { exact: true })).toBeVisible();
    await expect(optional.getByText("Registra un contrato para esta renta antes de abrir su inspección de entrada.", { exact: true })).toBeVisible();
    if (journey.action === "existing_renter") {
      await preferencesLink.press("Enter");
      await expect(second).toHaveURL(`${baseURL}${preferencesHref}`);
      const preferencesHeading = second.getByRole("heading", { name: "Cómo recibir avisos de Crecy", exact: true });
      await expect(preferencesHeading).toBeVisible();
      await expect(second.getByRole("button", { name: "Guardar preferencias", exact: true })).toBeVisible();
      await assertNarrow(second);
      await second.getByRole("link", { name: "Solicitudes de privacidad", exact: true }).press("Enter");
      await expect(second).toHaveURL(`${baseURL}/settings/privacy?${new URLSearchParams({ returnTo: preferencesHref })}`);
      await second.getByRole("link", { name: "Back", exact: true }).press("Enter");
      await expect(second).toHaveURL(`${baseURL}${preferencesHref}`);
      await expect(preferencesHeading).toBeVisible();
      await second.getByRole("link", { name: "Volver", exact: true }).press("Enter");
      await expect(second).toHaveURL(`${baseURL}${rentalHref}`);
      await expect(optional.getByText("Tu cuenta usa las preferencias de notificación predeterminadas.", { exact: true })).toBeVisible();
    }
    if (journey.action !== "existing_renter") {
      await second.getByRole("link", { name: "Volver a mis rentas", exact: true }).click();
      await expect(second).toHaveURL(`${baseURL}/app/rentals?lang=es-MX`);
      await expect(second.getByRole("heading", { name: "Todas tus rentas en un solo lugar", exact: true })).toBeVisible();
      const savedRental = second.getByRole("link", { name: new RegExp(space) });
      await expect(savedRental).toHaveAttribute("href", `${exactRental}?lang=es-MX`);
      await savedRental.click();
      await expect(second).toHaveURL(`${baseURL}${exactRental}?lang=es-MX`);
    }
    if (journey.returnLabel) await second.getByRole("link", { name: journey.returnLabel, exact: true }).click();
    await expect(second).toHaveURL(`${baseURL}${firstActionPath}`);
    await expect(actionHeading).toBeVisible();
    const readback = databaseRead(`
      select jsonb_build_object('rental', jsonb_build_object('workspaceLocale',o.default_locale,'country',p.country_code,'currency',b.functional_currency_code,'accountingBookId',b.id,
        'firstAction',d.receipt->>'firstAction','name',u.unit_code,
        'listings',(select count(*) from public.rental_listings l where l.organization_id=o.id),
        'tenancies',(select count(*) from public.tenancies t where t.organization_id=o.id),
        'invitations',(select count(*) from public.invitations i where i.organization_id=o.id),
        'charges',(select count(*) from public.charges c where c.organization_id=o.id)),
        'optionalSetup',jsonb_build_object(
        'paymentConnections',(select count(*) from public.provider_connections c where c.organization_id=o.id),
        'notificationPreferencesVersion',(select p.preferences_version from public.profiles p where p.user_id='${actor}')),
        'privacyRequests',(select count(*) from public.privacy_requests r where r.requester_user_id='${actor}'))
      from public.units u join public.organizations o on o.id=u.organization_id
      join public.properties p on p.id=u.property_id and p.organization_id=o.id
      join public.accounting_books b on b.id=p.accounting_book_id and b.organization_id=o.id
      join private.inventory_setup_drafts d on d.organization_id=o.id and d.actor_user_id='${actor}'
        and d.form_kind='rental' and d.receipt->>'unitId'=u.id::text and d.fields='{}'::jsonb
      where u.id='${result.unitId}';`) as { rental: { accountingBookId: string }; optionalSetup: unknown; privacyRequests: number };
    expect(readback.rental).toMatchObject({
      workspaceLocale: "fr-CA", country: "CA", currency: "CAD", firstAction: journey.action, name: space,
      accountingBookId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      listings: 0, tenancies: 0, invitations: 0, charges: 0,
    });
    expect(readback.optionalSetup).toEqual({ paymentConnections: 0, notificationPreferencesVersion: 1 });
    await testInfo.attach("Spanish private rental readback", { body: JSON.stringify(readback.rental), contentType: "application/json" });
    await testInfo.attach("Optional first-rental setup readback", { body: JSON.stringify(readback.optionalSetup), contentType: "application/json" });
    if (journey.action === "later") {
      const effects = databaseRead(`
        select jsonb_build_object('unitId', u.id, 'organizationId', u.organization_id,
          'rentalCreates', (select count(*) from audit.audit_events a where a.organization_id=u.organization_id
            and a.resource_id=u.id and a.action_code='homeowner_rental.created'),
          'units', (select count(*) from public.units i where i.organization_id=u.organization_id),
          'payments', (select count(*) from public.payments p where p.organization_id=u.organization_id),
          'notifications', (select count(*) from private.notification_jobs n where n.organization_id=u.organization_id))
        from public.units u where u.id='${result.unitId}';`);
      expect(effects).toMatchObject({ unitId: result.unitId, organizationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        rentalCreates: 1, units: 1, payments: 0, notifications: 0 });
      await testInfo.attach("Spanish deferred first-rental setup readback", {
        body: JSON.stringify({ ...readback.rental, ...(effects as object), locale: "es-MX", reopenedExactRental: true,
          bothNextActionsOptional: true }), contentType: "application/json",
      });
    }
    if (journey.action === "existing_renter") {
      expect(readback.privacyRequests).toBe(0);
      await testInfo.attach("Landlord preferences privacy return", {
        body: JSON.stringify({ locale: "es-MX", unitId: result.unitId, exactRentalRecovered: true,
          preferenceVersionPreserved: true, privacyRequests: readback.privacyRequests }), contentType: "application/json",
      });
    }
    if (journey.action === "find_renter") {
      const intake = second.getByRole("region", { name: "Recepción de solicitudes", exact: true });
      await expect(intake.getByText("Solo datos de contacto y mudanza", { exact: true })).toBeVisible();
      await expect(intake.getByText("Para recibir documentos privados se necesita una política aprobada para esta propiedad.", { exact: true })).toBeVisible();
      await expect(second.getByRole("link", { name: "Ver solicitudes verificadas (en inglés)", exact: true })).toHaveAttribute("href", `${exactRental}/applications`);
      const save = second.getByRole("button", { name: "Guarda el borrador", exact: true });
      const rent = second.getByLabel("Renta mensual (CAD)", { exact: true });
      await save.press("Enter");
      await expect(second.locator(":focus")).toContainText("Ingresa la renta con un máximo de dos decimales.");
      await expect(rent).toHaveAccessibleDescription("Ingresa la renta con un máximo de dos decimales.");
      await expect(rent).toBeEditable();
      await rent.fill("1450.25");
      const available = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
      await second.locator("#listing-available").fill(available);
      const description = "Espacio con entrada independiente y área de lavado compartida.";
      await second.getByLabel("Descripción", { exact: true }).fill(description);
      const criteria = "Revisamos los comprobantes de ingresos que presentes.";
      const criteriaInput = second.getByLabel("Criterios de ingresos, crédito y otros aspectos", { exact: true });
      const incomeEvidence = second.getByRole("checkbox", { name: "Recibos de nómina u otros comprobantes de ingresos", exact: true });
      await criteriaInput.fill(criteria);
      await incomeEvidence.check();
      const saved = second.waitForResponse((reply) => new URL(reply.url()).pathname === "/api/v1/rental-listings" && reply.request().method() === "POST");
      await save.click();
      const listingResponse = await saved;
      expect(listingResponse.status()).toBe(200);
      const draft = await listingResponse.json();
      expect(draft.publicId).toMatch(/^[0-9a-f-]{36}$/);
      expect(draft.listingId).toMatch(/^[0-9a-f-]{36}$/);
      expect(draft).toMatchObject({ status: "draft", visibility: "unlisted", version: 1 });
      const publicPage = await request.get(`${baseURL}/l/${draft.publicId}`, { maxRedirects: 0 });
      expect(publicPage.status()).toBe(404);
      const publicBody = await publicPage.text();
      expect(publicBody).not.toContain(description);
      expect(publicBody).not.toContain(criteria);
      await second.reload();
      await expect(second).toHaveURL(`${baseURL}${firstActionPath}`);
      await expect(second.getByText("Borrador privado", { exact: true })).toBeVisible();
      await expect(second.getByLabel("Descripción", { exact: true })).toHaveValue(description);
      await expect(rent).toHaveValue("1450.25");
      await expect(criteriaInput).toHaveValue(criteria);
      await expect(incomeEvidence).toBeChecked();
      await expect(intake.getByText("Solo datos de contacto y mudanza", { exact: true })).toBeVisible();
      await expect(second.getByRole("button", { name: "Publica el enlace para compartir", exact: true })).toBeDisabled();
      await expect(second.getByRole("button", { name: "Add to Crecy discovery", exact: true })).toHaveCount(0);
      await expect(second.getByRole("button", { name: "Agrega a la búsqueda de Crecy", exact: true })).toHaveCount(0);
      const listingReadback = databaseRead(`
        select jsonb_build_object('unitId',l.unit_id,'status',l.status,'visibility',l.visibility,'version',l.version,
          'accountingBookId',b.id,'bookCurrency',b.functional_currency_code,
          'listingCurrency',l.currency_code,'rentMinor',l.rent_amount_minor,'country',p.country_code,
          'applicationRequirements',l.application_requirements,
          'publishedAt',l.published_at,'discoveredAt',l.discovered_at,
          'listingRows',(select count(*) from public.rental_listings l2 where l2.organization_id=l.organization_id),
          'photoRows',(select count(*) from public.rental_listing_photos ph where ph.listing_id=l.id),
          'saves',(select count(*) from audit.audit_events a where a.resource_id=l.id and a.action_code='rental_listing.saved'))
        from public.rental_listings l
        join public.units u on u.id=l.unit_id and u.organization_id=l.organization_id
        join public.properties p on p.id=u.property_id and p.organization_id=l.organization_id
        join public.accounting_books b on b.id=p.accounting_book_id and b.organization_id=l.organization_id
        where l.id='${draft.listingId}' and l.unit_id='${result.unitId}';`);
      expect(listingReadback).toMatchObject({ unitId: result.unitId, status: "draft", visibility: "unlisted", version: 1,
        accountingBookId: readback.rental.accountingBookId,
        bookCurrency: "CAD", listingCurrency: "CAD", rentMinor: 145025, country: "CA",
        applicationRequirements: { criteriaText: criteria, requiredDocumentTypes: ["income_evidence"], acceptedAlternatives: "",
          requirementsVersion: expect.stringMatching(/^[0-9a-f-]{36}$/) },
        publishedAt: null, discoveredAt: null, listingRows: 1, photoRows: 0, saves: 1 });
      await testInfo.attach("Spanish private listing readback", {
        body: JSON.stringify({ listing: listingReadback, anonymousStatus: publicPage.status() }), contentType: "application/json",
      });
    }
  } finally {
    await firstBrowser.close();
    await secondBrowser.close();
  }
});
