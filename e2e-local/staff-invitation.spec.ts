import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { renderNotification } from "@/lib/notifications/templates";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const team = "/settings/team";
const acceptance = `${team}/accept`;
const invitationApi = "/api/v1/staff/invitations";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function waitForPost(page: Page, path: string) {
  return page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === "POST");
}

async function openSyntheticLink(page: Page, url: URL) {
  try { await page.goto(url.href); } catch { throw new Error("The disposable staff invitation navigation failed."); }
  const opened = new URL(page.url());
  expect(opened.pathname).toBe(acceptance);
  expect(opened.searchParams.get("lang")).toBe("es-MX");
  expect(opened.searchParams.has("token_hash")).toBe(false);
}

test("a Mexican Spanish staff invitation preserves the invited identity, property, and MFA requirement", async ({ browser, baseURL }, testInfo) => {
  const fixture = await prepareLocalMaintenance();
  const { admin, ownerA, nonce, org, password, primaryProperty, read } = fixture;
  const email = `staff-invitation-es-${nonce}@example.invalid`;
  const origin = new URL(baseURL!).origin;
  const allowed = new Set([origin, new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin]);
  const contexts = await Promise.all([{}, { viewport: { width: 390, height: 844 } }, {}].map((options) => browser.newContext({ ...options, baseURL })));
  const counters = () => read<Record<string, number>>(`select jsonb_build_object(
    'stripeConnections',(select count(*) from public.provider_connections),
    'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
    'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
    'resendEvents',(select count(*) from private.resend_notification_events),
    'notificationDeliveries',(select count(*) from private.notification_deliveries));`);
  const providerBefore = counters();

  try {
    await Promise.all(contexts.map((context) => context.route("**/*", async (route) => {
      if (allowed.has(new URL(route.request().url()).origin)) await route.continue();
      else await route.abort();
    })));
    const [operator, recipient, unrelated] = await Promise.all(contexts.map((context) => context.newPage()));
    await signIn(operator, admin.email, password, team);
    const inviteButton = operator.getByRole("button", { name: "Invite staff member", exact: true });
    const inviteForm = operator.locator("form").filter({ has: inviteButton });
    await inviteForm.getByLabel("Email", { exact: true }).fill(email);
    await inviteForm.getByLabel("Role", { exact: true }).selectOption("maintenance_coordinator");
    await inviteForm.getByLabel("Invitation language", { exact: true }).selectOption("es-MX");
    await inviteForm.getByRole("checkbox", { name: "Handoff fixture primary", exact: true }).check();
    await inviteForm.getByRole("checkbox", { name: "Require MFA for this user", exact: true }).check();
    const submission = waitForPost(operator, invitationApi);
    await inviteButton.click();
    const response = await submission;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toMatchObject({ email, roleCode: "maintenance_coordinator",
      propertyIds: [primaryProperty], mfaRequired: true, locale: "es-MX" });
    const invite = await response.json() as { invitationId: string; membershipId: string; organizationId: string; deliveryState: string; activationUrl: string };
    expect(invite.deliveryState).toBe("queued");
    await expect(operator.getByRole("button", { name: "Copy activation link", exact: true })).toBeVisible();

    const readScope = () => read<{ userId: string; confirmed: boolean; invitationStatus: string; membershipStatus: string;
      roleCode: string; properties: string[]; locale: string; mfaRequired: boolean; activationAudits: number; activationEvents: number }>(`
      select jsonb_build_object('userId',m.user_id,'confirmed',u.email_confirmed_at is not null,'invitationStatus',i.status,
        'membershipStatus',m.status,'roleCode',m.role_code,'locale',i.locale,'mfaRequired',m.mfa_required,
        'properties',(select jsonb_agg(s.property_id order by s.property_id) from public.membership_property_scopes s
          where s.organization_id=m.organization_id and s.membership_id=m.id),
        'activationAudits',(select count(*) from audit.audit_events a where a.organization_id=m.organization_id
          and a.resource_id=m.id and a.action_code='membership.activated'),
        'activationEvents',(select count(*) from private.outbox_events e where e.organization_id=m.organization_id
          and e.aggregate_id=m.id and e.event_type='membership.activated'))
      from public.invitations i join public.organization_memberships m on m.organization_id=i.organization_id and m.id=i.membership_id
      join auth.users u on u.id=m.user_id where i.organization_id=${org} and i.id=${quote(invite.invitationId)}
        and m.id=${quote(invite.membershipId)} and u.email=${quote(email)};`);
    const pending = readScope();
    expect(pending).toMatchObject({ confirmed: false, invitationStatus: "pending", membershipStatus: "invited", roleCode: "maintenance_coordinator",
      properties: [primaryProperty], locale: "es-MX", mfaRequired: true, activationAudits: 0, activationEvents: 0 });
    const jobs = read<{ id: string; templateCode: string; locale: string; payload: Record<string, unknown>; status: string;
      tokenHash: string; recipientUserId: string; authTokenRequired: boolean }[]>(`
      select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'templateCode',j.template_code,'locale',j.locale,'payload',j.payload,
        'status',j.status,'tokenHash',i.token_hash,'recipientUserId',j.recipient_user_id,'authTokenRequired',j.payload->'authTokenRequired')),'[]')
      from private.notification_jobs j join public.invitations i on i.organization_id=j.organization_id
        and j.idempotency_key='staff-invitation:'||i.id::text where j.organization_id=${org} and i.id=${quote(invite.invitationId)};`);
    expect(jobs).toHaveLength(1);
    const { id: jobId, templateCode, locale, status, tokenHash, recipientUserId, authTokenRequired, payload } = jobs[0];
    expect({ templateCode, locale, status, recipientUserId, authTokenRequired }).toEqual({ templateCode: "staff_invitation",
      locale: "es-MX", status: "queued", recipientUserId: pending.userId, authTokenRequired: true });
    const rendered = renderNotification(jobs[0]);
    if (!rendered?.ctaUrl) throw new Error("The private staff invitation did not render a confirm link.");
    expect(rendered.language).toBe("es");
    const confirm = new URL(rendered.ctaUrl);
    expect(confirm.origin).toBe(origin);
    expect(confirm.pathname).toBe("/auth/confirm");
    expect(confirm.searchParams.get("type")).toBe("magiclink");
    expect(confirm.searchParams.get("lang")).toBe("es-MX");
    expect(confirm.searchParams.get("token_hash") === payload.authTokenHash).toBe(true);
    const direct = new URL(confirm.searchParams.get("next") ?? "/", origin);
    expect(direct.origin).toBe(origin);
    expect(direct.pathname).toBe(acceptance);
    expect(direct.searchParams.get("lang")).toBe("es-MX");
    expect(sha256(direct.searchParams.get("token") ?? "")).toBe(tokenHash);
    const copied = new URL(invite.activationUrl);
    expect(copied.pathname === direct.pathname && copied.search === direct.search).toBe(true);

    await openSyntheticLink(recipient, direct);
    const signInLink = await recipient.getByRole("link", { name: "Iniciar sesión para continuar", exact: true }).getAttribute("href");
    const handoff = new URL(signInLink ?? "/", origin);
    expect(handoff.pathname).toBe("/login");
    expect(handoff.searchParams.get("lang")).toBe("es-MX");
    expect(handoff.searchParams.get("next") === `${direct.pathname}${direct.search}`).toBe(true);

    async function accept(page: Page, status: number) {
      const result = waitForPost(page, `${invitationApi}/accept`);
      await page.getByRole("button", { name: "Aceptar invitación al equipo", exact: true }).click();
      const receipt = await result;
      expect(receipt.status()).toBe(status);
      return receipt.json();
    }

    await signIn(unrelated, ownerA.email, password, acceptance);
    await openSyntheticLink(unrelated, direct);
    expect(await accept(unrelated, 403)).toMatchObject({ code: "INVITATION_RECIPIENT_MISMATCH" });
    await expect(unrelated.getByText("Inicia sesión con el correo electrónico que recibió esta invitación.", { exact: true })).toBeVisible();
    expect(readScope()).toEqual(pending);

    await openSyntheticLink(recipient, confirm);
    await expect(recipient.getByRole("main")).toHaveAttribute("lang", "es-MX");
    expect(readScope()).toEqual({ ...pending, confirmed: true });
    expect(await accept(recipient, 200)).toMatchObject({ membershipId: invite.membershipId, organizationId: invite.organizationId, status: "active" });
    await expect(recipient.getByRole("link", { name: "Abrir el centro de operaciones", exact: true })).toHaveAttribute("href", "/app?lang=es-MX");
    const active = readScope();
    expect(active).toEqual({ ...pending, confirmed: true, invitationStatus: "accepted", membershipStatus: "active", activationAudits: 1, activationEvents: 1 });
    expect(read<string>(`select to_json(status) from private.notification_jobs where organization_id=${org} and id=${quote(jobId)};`)).toBe("queued");
    const providerAfter = counters();
    expect(providerAfter).toEqual(providerBefore);
    await writeFile(testInfo.outputPath("staff-invitation-evidence.json"), JSON.stringify({ invitationId: invite.invitationId,
      membershipId: invite.membershipId, jobId, templateCode, locale, status, renderedSha256: sha256(rendered.body), pending, active,
      providerBefore, providerAfter }, null, 2), { mode: 0o600 });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
