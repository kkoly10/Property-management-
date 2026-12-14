import { createHash, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const ownerPath = "/owner/preferences?lang=es-MX";
const livingPath = "/more/preferences?lang=es-MX";
const apiPath = "/api/v1/notification-preferences";

function save(page: Page) {
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === apiPath && response.request().method() === "PUT");
  return Promise.all([request, page.getByRole("button", { name: "Guardar preferencias", exact: true }).click()]).then(([response]) => response);
}

test("Spanish portal preferences share one verified account record", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3283");
  const { org, admin, resident, ownerB, separateProperty, periodStart, command, read, password } = await prepareLocalMaintenance();
  const { ownerEntityId } = command(admin, `create_owner_entity(${org},'Synthetic resident-owner','person',
    ${quote(resident.email)},null,${quote(randomUUID())})`);
  command(admin, `create_ownership_interest(${org},${quote(separateProperty)},${quote(ownerEntityId)},0.5,
    ${quote(periodStart)},null,${quote(randomUUID())})`);
  const token = createHash("sha256").update(randomUUID()).digest("hex");
  const { invitationId } = command(admin, `invite_relationship_user(${org},${quote(resident.id)},'owner_entity',${quote(ownerEntityId)},
    ${quote(resident.email)},'en-US','crecy_owner',${quote(token)},${quote(token.slice(0, 10))},${quote(randomUUID())})`);
  expect(invitationId).toBeTruthy();
  command(resident, `accept_relationship_invitation(${quote(token)})`);
  const actorId = quote(resident.id);
  expect(read<string[]>(`select to_json(array_agg(relationship_type order by relationship_type))
    from public.user_relationships where user_id=${actorId} and organization_id=${org} and status='active';`))
    .toEqual(["owner_entity", "resident_person"]);

  type RecordState = { locale: string; textScale: string; version: number; emailPayments: boolean; rows: number; audits: number; events: number };
  const record = (id: string) => read<RecordState>(`select jsonb_build_object('locale',p.locale,'textScale',p.text_scale,'version',p.preferences_version,
    'emailPayments',coalesce((select enabled from public.notification_preferences where user_id=p.user_id and category='payments' and channel='email'),true),
    'rows',(select count(*) from public.notification_preferences where user_id=p.user_id),
    'audits',(select count(*) from audit.audit_events where actor_user_id=p.user_id and resource_id=p.user_id and action_code='notification_preferences.updated'),
    'events',(select count(*) from private.outbox_events where aggregate_id=p.user_id and event_type='notification_preferences.updated'))
    from public.profiles p where p.user_id=${quote(id)};`);
  const providers = () => read<Record<string, number>>(`select jsonb_build_object(
    'stripeConnections',(select count(*) from public.provider_connections),
    'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
    'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
    'resendEvents',(select count(*) from private.resend_notification_events),
    'notificationDeliveries',(select count(*) from private.notification_deliveries));`);
  const before = record(resident.id);
  const unrelated = record(ownerB.id);
  const providerBefore = providers();
  expect(before).toMatchObject({ locale: "en-US", textScale: "standard", emailPayments: true, audits: 0, events: 0 });

  await page.setViewportSize({ width: 1300, height: 900 });
  await signIn(page, resident.email, password, "/owner/preferences");
  await page.goto(ownerPath);
  await expect(page.getByRole("heading", { name: "Notificaciones y accesibilidad", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sesiones de la cuenta", exact: true }))
    .toHaveAttribute("href", `/settings/security/sessions?${new URLSearchParams({ returnTo: ownerPath })}`);
  const stale = await page.context().newPage();
  await stale.goto(livingPath);
  await expect(stale.getByRole("heading", { name: "Preferencias", exact: true })).toBeVisible();
  await expect(stale.getByLabel("Idioma y región")).toHaveValue(before.locale);

  await page.getByLabel("Idioma y región").selectOption("es-MX");
  await page.getByLabel("Tamaño del texto").selectOption("large");
  const paymentEmails = page.getByRole("table").getByRole("checkbox", { name: "Pagos y distribuciones por correo electrónico", exact: true });
  await expect(paymentEmails).toBeChecked();
  await paymentEmails.uncheck();
  const saved = await save(page);
  expect(saved.status()).toBe(200);
  expect(saved.request().postDataJSON()).toMatchObject({ locale: "es-MX", textScale: "large", expectedVersion: before.version,
    channels: { email: { payments: false } } });
  await expect(page.getByText("Se guardaron tus preferencias de notificaciones y accesibilidad.", { exact: true })).toBeVisible();
  const after = record(resident.id);
  expect(after).toEqual({ ...before, locale: "es-MX", textScale: "large", emailPayments: false, version: before.version + 1, rows: 20, audits: 1, events: 1 });

  await stale.getByLabel("Idioma y región").selectOption("fr-CA");
  const conflict = await save(stale);
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toMatchObject({ code: "VERSION_CONFLICT" });
  await expect(stale.getByText("Tus preferencias cambiaron. Actualiza la página e inténtalo de nuevo.", { exact: true })).toBeVisible();
  expect(record(resident.id)).toEqual(after);
  await stale.reload();
  await expect(stale.getByLabel("Idioma y región")).toHaveValue(after.locale);
  await expect(stale.getByLabel("Tamaño del texto")).toHaveValue(after.textScale);
  await expect(stale.getByRole("table").getByRole("checkbox", { name: "Pagos y recibos por correo electrónico", exact: true })).not.toBeChecked();

  const other = await browser.newContext({ baseURL });
  try {
    const owner = await other.newPage();
    await signIn(owner, ownerB.email, password, "/owner/preferences");
    await owner.goto(ownerPath);
    await expect(owner.getByLabel("Idioma y región")).toHaveValue(unrelated.locale);
    await expect(owner.getByRole("table").getByRole("checkbox", { name: "Pagos y distribuciones por correo electrónico", exact: true })).toBeChecked();
    expect(record(ownerB.id)).toEqual(unrelated);
  } finally {
    await other.close();
  }
  expect(providers()).toEqual(providerBefore);
  await testInfo.attach("portal-preferences-language-readback", { body: JSON.stringify({
    actorScopes: ["owner_entity", "resident_person"], ownerSaveStatus: saved.status(), staleSaveStatus: conflict.status(),
    originalVersion: before.version, currentVersion: after.version, rows: after.rows, audits: after.audits, events: after.events,
    locale: after.locale, textScale: after.textScale, emailPayments: after.emailPayments,
    sameRecordFromBothPortals: true, unrelatedActorUnchanged: true, providerCountersUnchanged: true,
  }), contentType: "application/json" });
});
