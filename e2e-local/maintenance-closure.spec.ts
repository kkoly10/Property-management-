import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const origin = "http://127.0.0.1:3248";
const readinessPath = "/settings/organization-closure";
const blockerLabel = "Maintenance requests awaiting closure";

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const encoded = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(encoded)) throw new Error("Invalid disposable factor.");
  const decoded = Buffer.alloc(Math.floor(encoded.length * 5 / 8));
  let remaining = 0;
  let pending = 0;
  let offset = 0;
  for (const character of encoded) {
    pending = (pending << 5) | alphabet.indexOf(character);
    remaining += 5;
    if (remaining >= 8) {
      remaining -= 8;
      decoded[offset++] = pending >>> remaining;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", decoded).update(counter).digest();
  return String((digest.readUInt32BE(digest[digest.length - 1] & 0xf) & 0x7fff_ffff) % 1000000).padStart(6, "0");
}

test("closure readiness leads to a property-scoped disposition and retains the resident report", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(origin);
  const { admin, predecessor, successor, resident, password, read, org } = await prepareLocalMaintenance();
  const organizationStatus = () => read<string>(`select to_json(status) from public.organizations where id=${org};`);
  const initialOrganizationStatus = organizationStatus();
  const title = "Fixture duplicate water report";
  const original = "Water was reported beneath the kitchen sink beside the cold supply line.";
  const reason = "Matched this duplicate to the original repair after checking the synthetic service register.";
  const contexts = await Promise.all([1024, 390, 768, 390].map(width => browser.newContext({
    baseURL, viewport: { width, height: 900 }, timezoneId: "UTC",
  })));
  const [ownerPage, operatorPage, outsiderPage, residentPage] = await Promise.all(contexts.map(context => context.newPage()));
  let requestId: string;
  const operatorPath = () => `/app/maintenance/${requestId}`;
  const residentPath = () => `/maintenance/${requestId}`;
  const residentDetailUrl = () => `${residentPath()}?lang=es-MX`;
  const liveCount = () => ownerPage.getByRole("heading", { name: "Open operations", exact: true }).locator("xpath=../..")
    .locator("dt").filter({ hasText: blockerLabel }).locator("xpath=following-sibling::dd");

  try {
    await test.step("submit the original request from the resident portal", async () => {
      await signIn(residentPage, resident.email, password, "/home");
      await residentPage.goto("/home?lang=es-MX");
      await residentPage.getByRole("main").getByRole("link", { name: /Solicitudes de mantenimiento/ }).click();
      await expect(residentPage).toHaveURL(`${origin}/maintenance?lang=es-MX`);
      await expect(residentPage.getByRole("heading", { name: "Solicitudes de mantenimiento", exact: true })).toBeVisible();
      await residentPage.getByRole("link", { name: "Reportar un problema", exact: true }).first().click();
      await expect(residentPage).toHaveURL(`${origin}/maintenance/new?lang=es-MX`);
      await expect(residentPage.getByRole("heading", { name: "Reportar un problema", exact: true })).toBeVisible();
      await expect(residentPage.getByRole("combobox", { name: "Categoría", exact: true })).toHaveValue("plumbing");
      await residentPage.getByLabel("¿Qué necesita atención?").fill(title);
      await residentPage.getByLabel("Describe el problema").fill(original);
      const submitted = residentPage.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/maintenance-requests"
        && response.request().method() === "POST");
      await residentPage.getByRole("button", { name: "Enviar solicitud", exact: true }).click();
      const response = await submitted;
      expect(response.status(), await response.text()).toBe(201);
      ({ maintenanceRequestId: requestId } = await response.json());
      await expect(residentPage).toHaveURL(`${origin}${residentDetailUrl()}`);
      await expect(residentPage.getByRole("list", { name: "Avance de la solicitud de mantenimiento" })).toBeVisible();
      await expect(residentPage.getByRole("heading", { name: title })).toBeVisible();
      await expect(residentPage.getByText(original, { exact: true })).toBeVisible();
    });

    await test.step("enroll a disposable owner authenticator and open the actionable blocker", async () => {
      await signIn(ownerPage, admin.email, password, readinessPath);
      await expect(ownerPage.getByText("Verify your authenticator", { exact: true })).toBeVisible();
      await ownerPage.getByRole("link", { name: "Continue to security check" }).click();
      await ownerPage.getByRole("button", { name: "Set up authenticator" }).click();
      await expect(ownerPage.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
      const factor = await ownerPage.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
      if (!factor) throw new Error("Disposable factor missing.");
      await ownerPage.getByLabel("Six-digit code").fill(authenticatorCode(factor));
      await ownerPage.getByRole("button", { name: "Verify and continue" }).click();
      await expect(ownerPage.getByRole("heading", { name: "Identity verified" })).toBeVisible();
      await ownerPage.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(liveCount()).toHaveText("1");
      await ownerPage.getByRole("button", { name: "Request closure review" }).click();
      await ownerPage.getByRole("button", { name: "Record current readiness" }).click();
      await expect(ownerPage.getByText("Readiness reviewed", { exact: false })).toBeVisible();
      await ownerPage.getByRole("link", { name: blockerLabel }).click();
      await expect(ownerPage).toHaveURL(url => url.pathname === "/app/maintenance" && url.searchParams.get("view") === "open");
      await ownerPage.locator(`a[href="${operatorPath()}"]`).first().click();
      await expect(ownerPage.getByRole("heading", { name: title })).toBeVisible();
    });

    await test.step("require exact property authority and confirm closure from the mobile operator detail", async () => {
      await signIn(outsiderPage, successor.email, password, "/app/maintenance");
      const denied = await outsiderPage.goto(operatorPath());
      expect(denied?.status()).toBe(404);
      await expect(outsiderPage.getByRole("heading", { name: title })).toHaveCount(0);
      await expect(outsiderPage.getByRole("button", { name: "Confirm request closure" })).toHaveCount(0);

      await signIn(operatorPage, predecessor.email, password, operatorPath());
      await expect(operatorPage.getByRole("heading", { name: "Close without a work order" })).toBeVisible();
      await operatorPage.getByLabel("Outcome", { exact: true }).selectOption("duplicate");
      await operatorPage.getByLabel("Internal note", { exact: true }).fill(reason);
      await operatorPage.getByRole("checkbox", { name: "Close this request and keep it in history." }).check();
      await operatorPage.getByRole("button", { name: "Confirm request closure", exact: true }).click();
      await expect(operatorPage.getByRole("heading", { name: "Closed without a work order" })).toBeVisible();
      await expect(operatorPage.getByText(reason, { exact: true })).toBeVisible();
      await expect(operatorPage.getByRole("button", { name: "Confirm request closure" })).toHaveCount(0);
      await operatorPage.reload();
      await expect(operatorPage.getByText("Duplicate request", { exact: true })).toBeVisible();
      await expect.poll(() => operatorPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(1);
      await operatorPage.screenshot({ path: testInfo.outputPath("390px-maintenance-disposition.png"), fullPage: true });
    });

    await test.step("verify safe resident history, live and saved counts, and the exact receipt", async () => {
      await residentPage.reload();
      const closed = residentPage.getByText("El equipo de la propiedad cerró esta solicitud.", { exact: true });
      await expect(closed).toBeVisible();
      await expect(residentPage.getByText(original, { exact: true })).toBeVisible();
      await expect(residentPage.getByText(reason, { exact: true })).toHaveCount(0);
      await expect(residentPage.getByText("Duplicate request", { exact: true })).toHaveCount(0);
      await expect(residentPage.getByText("Completada", { exact: true })).toHaveCount(0);
      await residentPage.getByRole("link", { name: "Solicitudes", exact: true }).click();
      await expect(residentPage).toHaveURL(`${origin}/maintenance?lang=es-MX`);
      await residentPage.getByRole("link", { name: "Historial", exact: true }).click();
      await expect(residentPage).toHaveURL(`${origin}/maintenance?view=history&lang=es-MX`);
      await residentPage.locator(`a[href="${residentDetailUrl()}"]`).click();
      await expect(residentPage).toHaveURL(`${origin}${residentDetailUrl()}`);
      await expect(closed).toBeVisible();
      await expect(residentPage.getByText(original, { exact: true })).toBeVisible();
      await expect(residentPage.getByText(reason, { exact: true })).toHaveCount(0);
      await expect.poll(() => residentPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(1);

      await ownerPage.goto(readinessPath);
      await expect(liveCount()).toHaveText("0");
      await expect(ownerPage.getByRole("link", { name: blockerLabel })).toHaveCount(0);
      await ownerPage.getByText("Saved readiness receipt", { exact: true }).click();
      await expect(ownerPage.locator("details").filter({ hasText: "Saved readiness receipt" })
        .locator("dt").filter({ hasText: blockerLabel }).locator("xpath=following-sibling::dd")).toHaveText("1");

      const request = quote(requestId);
      const receipt = read(`select jsonb_build_object('report',r.description,'status',r.status,'version',r.version,
        'outcome',d.disposition,'note',d.reason,'actor',d.actor_user_id,'workOrders',
        (select count(*) from public.work_orders w where w.maintenance_request_id=r.id),
        'audits',(select count(*) from audit.audit_events a where a.resource_id=r.id and a.action_code='maintenance_request.closed_without_work_order'
          and not (a.after_data ? 'reason')),
        'events',(select count(*) from private.outbox_events e where e.aggregate_id=r.id and e.event_type='maintenance_request.closed_without_work_order'
          and not (e.payload ?| array['reason','disposition'])))
        from public.maintenance_requests r join private.maintenance_request_dispositions d on d.request_id=r.id
        where r.id=${request} and r.organization_id=${org};`);
      expect(receipt).toEqual({ report: original, status: "closed", version: 2, outcome: "duplicate", note: reason,
        actor: predecessor.id, workOrders: 0, audits: 1, events: 1 });
      expect(organizationStatus()).toBe(initialOrganizationStatus);
      await testInfo.attach("resident-maintenance-language-continuity", {
        contentType: "application/json",
        body: JSON.stringify({
          locale: "es-MX", viewport: 390, homeToComposer: true, exactSubmittedDetail: true,
          exactClosedHistoryDetail: true, preservesAuthoredReport: true, hidesInternalDisposition: true,
          receiptVersion: 2, closureAudit: 1, closureEvent: 1, workOrders: 0,
        }),
      });
    });
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});
