import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const origin = "http://127.0.0.1:3200";
const safeId = /^[a-f0-9-]{36}$/i;
const priceChoice = { path: "property_manager", plan: "pro", country: "CA", period: "annual", lang: "es-MX" };

function readNative<T>(sql: string): T {
  const database = new URL(process.env.CRECY_OPERATOR_SIGNUP_E2E_DB_URL!);
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || !database.port || database.pathname !== "/postgres") {
    throw new Error("The signup browser check requires a disposable loopback database.");
  }
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("PG")) delete env[name];
  }
  const psql = join(process.env.CRECY_TEST_POSTGRES_BIN ?? "", "psql");
  try {
    return JSON.parse(execFileSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", database.toString(), "-c", sql], {
      encoding: "utf8", env, timeout: 10_000, stdio: ["ignore", "pipe", "pipe"],
    })) as T;
  } catch {
    throw new Error("Could not read native signup evidence from the disposable database.");
  }
}

function signupState(email: string) {
  if (!/^operator-signup-[a-f0-9-]{36}@example\.test$/.test(email)) throw new Error("Expected a synthetic signup identity.");
  return readNative<{
    accounts: number;
    confirmed: number;
    intents: Array<{ id: string; path: string; plan: string; country: string; period: string; workspaceBound: boolean }>;
    workspaces: number;
    memberships: number;
    consents: number;
    subscriptions: number;
    providers: Record<string, number>;
  }>(`with account as (select id, email_confirmed_at from auth.users where email = '${email}')
    select jsonb_build_object(
      'accounts', (select count(*) from account),
      'confirmed', (select count(*) from account where email_confirmed_at is not null),
      'intents', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'path', i.customer_path, 'plan', i.intended_plan,
        'country', i.price_book, 'period', i.billing_period, 'workspaceBound', i.organization_id is not null))
        from private.signup_pricing_intents i join account a on a.id = i.actor_user_id), '[]'::jsonb),
      'workspaces', (select count(*) from public.organizations o join account a on a.id = o.created_by),
      'memberships', (select count(*) from public.organization_memberships m join account a on a.id = m.user_id),
      'consents', (select count(*) from public.consent_records c join account a on a.id = c.user_id),
      'subscriptions', (select count(*) from public.organization_subscriptions s join public.organizations o on o.id = s.organization_id
        join account a on a.id = o.created_by),
      'providers', jsonb_build_object('resendEvents', (select count(*) from private.resend_notification_events),
        'notificationDeliveries', (select count(*) from private.notification_deliveries),
        'stripeConnections', (select count(*) from public.provider_connections),
        'stripePaymentWebhooks', (select count(*) from private.provider_webhook_events),
        'platformBillingWebhooks', (select count(*) from private.platform_billing_events)));
  `);
}

type Capture = { recipient: string; subject: string; rawLink: string; htmlLinkMatches: boolean };

function capturedMessage(mailbox: string): Capture {
  try {
    const [line, ...other] = readFileSync(mailbox, "utf8").trim().split("\n");
    if (!line || other.length !== 0) throw new Error();
    const message = JSON.parse(line) as Capture;
    if (typeof message.rawLink !== "string") throw new Error();
    return message;
  } catch {
    throw new Error("Expected exactly one synthetic rendered signup confirmation.");
  }
}

test("a new Spanish operator verifies the exact priced signup on another device", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(origin);
  const mailbox = process.env.CRECY_OPERATOR_SIGNUP_MAILBOX!;
  const email = `operator-signup-${randomUUID()}@example.test`;
  const password = `local-signup-${randomUUID()}`;
  const mask = "o•••@example.test";
  const [small, fresh] = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 320, height: 780 } }),
    browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }),
  ]);

  try {
    const before = signupState(email);
    expect(before).toMatchObject({ accounts: 0, confirmed: 0, intents: [], workspaces: 0, memberships: 0, consents: 0, subscriptions: 0 });
    expect(Object.keys(before.providers)).toHaveLength(5);
    expect(Object.values(before.providers).every((count) => count === 0)).toBe(true);

    const first = await small.newPage();
    await first.goto(`/signup?${new URLSearchParams(priceChoice)}`);
    await expect(first.getByRole("heading", { name: "Crea tu cuenta de Crecy", exact: true })).toBeVisible();
    await expect(first.getByText("C$1,690 CAD / año · Tu plan preferido para después de la prueba", { exact: true })).toBeVisible();
    await expect(first.getByRole("link", { name: "Términos para operadores (en inglés)", exact: true }))
      .toHaveAttribute("hreflang", "en");
    await first.getByRole("textbox", { name: "Correo de trabajo", exact: true }).fill(email);
    await first.getByLabel("Contraseña", { exact: true }).fill(password);
    await first.getByRole("button", { name: "Crear cuenta", exact: true }).press("Enter");
    await expect(first.getByRole("heading", { name: "Revisa tu correo electrónico", exact: true })).toBeVisible();
    await expect(first.getByText(`Si hay un enlace de Crecy para ${mask}`, { exact: false })).toBeVisible();
    await expect(first.getByLabel("Contraseña", { exact: true })).toHaveCount(0);
    await expect(first.getByRole("link", { name: "Usar otro correo electrónico", exact: true })).toBeVisible();
    await expect(first.getByRole("button", { name: "Solicitar un nuevo enlace", exact: true })).toBeVisible();
    await expect.poll(() => first.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(1);
    expect(await first.evaluate(() => sessionStorage.getItem("crecy-signup-masked-email"))).toBe(mask);

    const checkEmail = new URL(first.url());
    const intent = checkEmail.searchParams.get("intent");
    if (!intent || !safeId.test(intent)) throw new Error("The signup confirmation did not retain its opaque pricing intent.");
    expect(checkEmail.pathname).toBe("/signup");
    expect(Object.fromEntries(checkEmail.searchParams)).toEqual({ ...priceChoice, check_email: "1", intent });
    const pending = signupState(email);
    expect(pending).toEqual({ ...before, accounts: 1, intents: [
      { id: intent, path: "property_manager", plan: "pro", country: "CA", period: "annual", workspaceBound: false },
    ] });

    const mail = capturedMessage(mailbox);
    expect(mail.recipient).toBe(email);
    expect(mail.subject).toBe("Confirma tu correo electrónico");
    expect(mail.htmlLinkMatches).toBe(true);
    let link: URL;
    try {
      link = new URL(mail.rawLink);
    } catch {
      throw new Error("The rendered signup confirmation is malformed.");
    }
    const resume = `/onboarding/continue?${new URLSearchParams({ intent, path: "property_manager" })}`;
    expect(link.origin === origin && link.pathname === "/auth/confirm" && !link.hash).toBe(true);
    expect(link.searchParams.get("lang") === "es-MX" && link.searchParams.get("type") === "signup"
      && link.searchParams.get("next") === resume && link.searchParams.getAll("token_hash").length === 1).toBe(true);
    expect(await fresh.cookies()).toHaveLength(0);

    const second = await fresh.newPage();
    // The real credential stays out of page navigation logs, reports and screenshots.
    const redeemed = await second.request.get(link.href, { maxRedirects: 0 }).catch(() => {
      throw new Error("The disposable signup confirmation request failed.");
    });
    expect(redeemed.status()).toBe(307);
    expect(redeemed.headers().location === `${origin}${resume}&lang=es-MX`).toBe(true);
    expect(redeemed.headers()["referrer-policy"]).toBe("no-referrer");
    await second.goto(`${resume}&lang=es-MX`);
    await expect(second).toHaveURL(`${origin}/onboarding/organization?path=property_manager&intent=${intent}&lang=es-MX`);
    await expect(second.getByRole("heading", { name: "Crea tu espacio de trabajo", exact: true })).toBeVisible();
    await expect(second.getByText(/Plan preferido Pro · Canadá · anual/)).toBeVisible();
    await expect(second.getByText("Prueba de Growth · 30 días", { exact: true })).toBeVisible();
    await expect(second.getByLabel("País de la oficina principal")).toHaveValue("CA");
    await expect(second.getByRole("checkbox", { name: /Acepto los documentos/ })).not.toBeChecked();
    expect(signupState(email)).toEqual({ ...pending, confirmed: 1 });

    await testInfo.attach("operator-signup-capture-readback", { contentType: "application/json", body: JSON.stringify({
      locale: "es-MX", path: "property_manager", plan: "pro", country: "CA", period: "annual",
      trialDisplayed: "growth", neutralMaskedCheckEmail: true, renderedPlainAndHtmlMatch: true,
      exactActorBoundIntent: true, verifiedOnSecondDevice: true, confirmedAccounts: 1, intents: 1,
      workspaces: 0, memberships: 0, consents: 0, subscriptions: 0, providerCounters: before.providers,
    }) });
  } finally {
    try {
      await Promise.all([small.close(), fresh.close()]);
    } finally {
      rmSync(mailbox, { force: true });
    }
  }
});

test("a Spanish landlord verifies Free signup and opens the first private basement action", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(origin);
  const mailbox = process.env.CRECY_OPERATOR_SIGNUP_MAILBOX!;
  const nonce = randomUUID();
  const email = `operator-signup-${nonce}@example.test`;
  const password = `local-signup-${randomUUID()}`;
  const choice = { path: "self_managing", plan: "free", country: "CA", period: "monthly", lang: "es-MX" };
  const rentalName = "Sótano privado de prueba";
  const [small, fresh] = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 320, height: 780 } }),
    browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }),
  ]);

  try {
    const before = signupState(email);
    expect(before).toMatchObject({ accounts: 0, confirmed: 0, intents: [], workspaces: 0, memberships: 0, consents: 0, subscriptions: 0 });
    expect(Object.keys(before.providers)).toHaveLength(5);
    expect(Object.values(before.providers).every((count) => count === 0)).toBe(true);

    const first = await small.newPage();
    await first.goto(`/pricing?${new URLSearchParams({ path: choice.path, country: choice.country, period: choice.period, lang: choice.lang })}`);
    const signupPath = `/signup?${new URLSearchParams(choice)}`;
    await first.getByRole("link", { name: "Comenzar gratis", exact: true }).and(first.locator(`a[href="${signupPath}"]`)).click();
    await expect(first).toHaveURL(`${origin}${signupPath}`);
    await expect(first.getByRole("heading", { name: "Crea tu cuenta de arrendador", exact: true })).toBeVisible();
    await expect(first.getByText("Free · Canadá", { exact: true })).toBeVisible();
    const landlordEmail = first.getByRole("textbox", { name: "Correo electrónico", exact: true });
    await expect(landlordEmail).toBeVisible();
    await landlordEmail.fill(email);
    await first.getByLabel("Contraseña", { exact: true }).fill(password);
    await first.getByRole("button", { name: "Crear cuenta", exact: true }).press("Enter");
    await expect(first.getByRole("heading", { name: "Revisa tu correo electrónico", exact: true })).toBeVisible();
    await expect(first.getByText("Si hay un enlace de Crecy para o•••@example.test", { exact: false })).toBeVisible();
    const checkEmail = new URL(first.url());
    const intent = checkEmail.searchParams.get("intent");
    if (!intent || !safeId.test(intent)) throw new Error("The landlord signup did not retain its pricing intent.");
    expect(checkEmail.pathname).toBe("/signup");
    expect(Object.fromEntries(checkEmail.searchParams)).toEqual({ ...choice, check_email: "1", intent });
    const exactIntent = { id: intent, path: choice.path, plan: choice.plan, country: choice.country, period: choice.period, workspaceBound: false };
    const pending = signupState(email);
    expect(pending).toEqual({ ...before, accounts: 1, intents: [exactIntent] });

    const mail = capturedMessage(mailbox);
    expect(mail.recipient === email && mail.subject === "Confirma tu correo electrónico" && mail.htmlLinkMatches).toBe(true);
    let link: URL;
    try { link = new URL(mail.rawLink); } catch { throw new Error("The private landlord verification URL is malformed."); }
    const resume = `/onboarding/continue?${new URLSearchParams({ intent, path: choice.path })}`;
    expect(link.origin === origin && link.pathname === "/auth/confirm" && !link.hash).toBe(true);
    expect(link.searchParams.get("lang") === choice.lang && link.searchParams.get("type") === "signup"
      && link.searchParams.get("next") === resume && link.searchParams.getAll("token_hash").length === 1).toBe(true);
    expect(await fresh.cookies()).toHaveLength(0);
    const second = await fresh.newPage();
    const verified = await second.request.get(link.href, { maxRedirects: 0 }).catch(() => {
      throw new Error("The disposable landlord verification request failed.");
    });
    expect(verified.status()).toBe(307);
    expect(verified.headers().location === `${origin}${resume}&lang=es-MX`).toBe(true);
    expect(verified.headers()["referrer-policy"]).toBe("no-referrer");
    await second.goto(`${resume}&lang=es-MX`);
    await expect(second).toHaveURL(`${origin}/onboarding/organization?path=self_managing&intent=${intent}&lang=es-MX`);
    await expect(second.getByRole("heading", { name: "Crea tu espacio de trabajo de rentas", exact: true })).toBeVisible();
    const progress = second.getByRole("complementary", { name: "Avance de la configuración" });
    await expect(progress.getByRole("listitem")).toHaveCount(1);
    await expect(progress.locator('[aria-current="step"]')).toContainText("Espacio para rentas");
    await expect(second.getByText(/Plan preferido Free · Canadá · mensual/)).toBeVisible();
    await expect(second.getByText("Prueba de Growth · 30 días", { exact: true })).toBeVisible();
    await expect(second.getByRole("combobox", { name: "País", exact: true })).toHaveValue("CA");
    expect(signupState(email)).toEqual({ ...pending, confirmed: 1 });

    const consent = second.getByRole("checkbox", { name: /Acepto los documentos/ });
    await expect(consent).not.toBeChecked();
    await second.getByLabel("Nombre del espacio de trabajo", { exact: true }).fill(`Rentas de prueba ${nonce.slice(0, 8)}`);
    await consent.check();
    await second.getByRole("button", { name: "Crea tu espacio de trabajo en Crecy", exact: true }).click();
    await expect(second).toHaveURL(`${origin}/app/rentals/new?lang=es-MX`);
    await expect(second.getByRole("heading", { name: "Cuéntanos sobre tu renta", exact: true })).toBeVisible();
    await expect(second.getByLabel("País", { exact: true })).toHaveValue("CA");
    await second.getByLabel("¿Qué quieres hacer después de agregar esta renta?").selectOption("existing_renter");
    await second.getByLabel("Tipo de espacio", { exact: true }).selectOption("basement");
    for (const [label, value] of [
      ["Calle y número", "34 Synthetic Crescent"], ["Ciudad", "Toronto"], ["Estado o provincia", "ON"],
      ["Código postal", "M5V 3L9"], ["Tu nombre legal completo o razón social", "Local Synthetic Operator"],
      ["Nombre de la renta, por ejemplo Departamento en sótano", rentalName],
    ]) await second.getByLabel(label, { exact: true }).fill(value);
    for (const label of ["Acceso a la entrada", "Acceso a la cocina", "Acceso al baño", "Acceso al área de lavado"]) {
      await second.getByLabel(label, { exact: true }).selectOption("private");
    }
    await second.getByRole("button", { name: "Revisa la configuración de la renta", exact: true }).click();
    await expect(second.getByRole("heading", { name: "Revisa los datos antes de crear la renta" })).toBeVisible();
    const creation = second.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/homeowner-rentals"
      && response.request().method() === "POST");
    await second.getByRole("button", { name: "Crea mi renta", exact: true }).click();
    const created = await creation;
    expect(created.status()).toBe(201);
    const receipt = await created.json() as { unitId: string; firstAction: string };
    if (!safeId.test(receipt.unitId)) throw new Error("The private rental creation did not return its exact unit.");
    expect(receipt.firstAction).toBe("existing_renter");
    await expect(second).toHaveURL(`${origin}/app/rentals/${receipt.unitId}/setup?lang=es-MX`);
    await expect(second.getByRole("heading", { name: "Registra una renta con contrato firmado", exact: true })).toBeVisible();
    await expect(second.getByLabel("Monto de la renta (CAD)", { exact: true })).toBeVisible();

    const after = signupState(email);
    expect(after).toEqual({ ...pending, confirmed: 1, intents: [{ ...exactIntent, workspaceBound: true }],
      workspaces: 1, memberships: 1, consents: 1, subscriptions: 1 });
    const readback = readNative<Record<string, unknown>>(`select jsonb_build_object(
      'unitId',u.id,'unitType',u.unit_type,'country',p.country_code,'currency',b.functional_currency_code,
      'trialPlan',s.plan_code,'trialActive',s.status='trialing' and s.trial_ends_at>now(),'firstAction',d.receipt->>'firstAction',
      'properties',(select count(*) from public.properties x where x.organization_id=o.id),
      'units',(select count(*) from public.units x where x.organization_id=o.id),
      'listings',(select count(*) from public.rental_listings x where x.organization_id=o.id),
      'tenancies',(select count(*) from public.tenancies x where x.organization_id=o.id),
      'charges',(select count(*) from public.charges x where x.organization_id=o.id),
      'chargeSchedules',(select count(*) from public.charge_schedules x where x.organization_id=o.id),
      'invitations',(select count(*) from public.invitations x where x.organization_id=o.id))
      from public.units u join public.organizations o on o.id=u.organization_id and o.customer_path='self_managing'
      join auth.users a on a.id=o.created_by and a.email='${email}' and a.email_confirmed_at is not null
      join private.signup_pricing_intents i on i.id='${intent}' and i.organization_id=o.id and i.actor_user_id=a.id
      join public.properties p on p.id=u.property_id and p.organization_id=o.id
      join public.accounting_books b on b.id=p.accounting_book_id and b.organization_id=o.id
      join public.organization_subscriptions s on s.organization_id=o.id and s.country_price_book='CA'
      join private.inventory_setup_drafts d on d.organization_id=o.id and d.actor_user_id=a.id and d.form_kind='rental'
        and d.receipt->>'unitId'=u.id::text and d.fields='{}'::jsonb where u.id='${receipt.unitId}';`);
    expect(readback).toEqual({ unitId: receipt.unitId, unitType: "basement", country: "CA", currency: "CAD", trialPlan: "growth",
      trialActive: true, firstAction: "existing_renter", properties: 1, units: 1, listings: 0, tenancies: 0, charges: 0, chargeSchedules: 0, invitations: 0 });
    await testInfo.attach("landlord-free-signup-first-action-readback", { contentType: "application/json", body: JSON.stringify({
      ...readback, locale: "es-MX", pricing: { path: choice.path, plan: choice.plan, country: choice.country, period: choice.period },
      privatelyVerifiedOnSecondDevice: true, actorBoundIntent: true, consentRecords: after.consents, providerCounters: after.providers,
    }) });
  } finally {
    try {
      await Promise.all([small.close(), fresh.close()]);
    } finally {
      rmSync(mailbox, { force: true });
    }
  }
});
