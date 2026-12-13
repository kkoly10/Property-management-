import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { renderNotification } from "@/lib/notifications/templates";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const acceptancePath = "/invitations/accept";
const invitationApi = "/api/v1/invitations";

type PortalInvitation = {
  templateCode: string;
  locale: string;
  status: string;
  channel: string;
  recipientUserId: string;
  recipientAddress: string;
  payload: Record<string, unknown>;
  digest: string;
  invitationStatus: string;
  relationshipStatus: string;
};

function capturePost(page: Page, path: string) {
  return page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === "POST");
}

async function openPrivateLink(page: Page, url: URL) {
  try {
    await page.goto(url.href);
  } catch {
    throw new Error("The local owner invitation could not be opened.");
  }
  expect(new URL(page.url()).pathname).toBe(acceptancePath);
  expect(new URL(page.url()).searchParams.has("token_hash")).toBe(false);
  await expect(page.getByRole("main")).toHaveAttribute("lang", "es-MX");
}

test("a first-time owner activates the exact portal invitation in Mexican Spanish", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareLocalMaintenance();
  const { admin, command, nonce, org, separateProperty, read, password, ownerB } = fixture;
  const address = `first-owner-${nonce}@example.invalid`;
  const ownerName = "First invited owner";
  const { ownerEntityId } = command(admin, `create_owner_entity(${org},${quote(ownerName)},'person',${quote(address)},null,'spanish-owner')`);
  command(admin, `create_ownership_interest(${org},${quote(separateProperty)},${quote(ownerEntityId)},1,current_date-1,null,'spanish-ownership')`);

  const readInvite = (id: string) => read<PortalInvitation>(`select jsonb_build_object(
    'templateCode',j.template_code,'locale',j.locale,'channel',j.channel,'status',j.status,
    'recipientAddress',j.recipient_address,'recipientUserId',j.recipient_user_id,'payload',j.payload,
    'digest',i.token_hash,'invitationStatus',i.status,'relationshipStatus',r.status)
    from public.invitations i join private.notification_jobs j on j.organization_id=i.organization_id
      and j.idempotency_key='relationship-invitation:'||i.id::text
    join public.user_relationships r on r.organization_id=i.organization_id and r.relationship_type=i.relationship_type
      and r.relationship_id=i.relationship_id and r.user_id=j.recipient_user_id
    where i.organization_id=${org} and i.id=${quote(id)} and i.invitation_type='owner_relationship'
      and i.relationship_id=${quote(ownerEntityId)};`);

  const invited = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const unrelated = await browser.newContext({ baseURL });
  const origin = new URL(baseURL!).origin;

  try {
    await signIn(page, admin.email, password, "/app/owner-statements");
    const row = page.locator("article").filter({ has: page.getByRole("heading", { name: ownerName, exact: true }) });
    await row.getByLabel("Invitation language", { exact: true }).selectOption("es-MX");
    const submission = capturePost(page, invitationApi);
    await row.getByRole("button", { name: "Invite owner to portal" }).click();
    const response = await submission;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toMatchObject({ relationshipId: ownerEntityId,
      relationshipType: "owner_entity", redirectSurface: "crecy_owner", locale: "es-MX", email: address });
    const receipt = await response.json() as { invitationId: string; deliveryState: string; activationUrl: string };
    expect(receipt.deliveryState).toBe("queued");
    await expect(row.getByText("Invitation queued", { exact: true })).toBeVisible();

    const { payload, digest: storedDigest, ...queued } = readInvite(receipt.invitationId);
    expect(queued).toMatchObject({ templateCode: "owner_invitation", locale: "es-MX", channel: "email", status: "queued",
      recipientAddress: address, recipientUserId: expect.any(String), invitationStatus: "pending", relationshipStatus: "invited" });
    const rendered = renderNotification({ ...queued, payload });
    expect(rendered?.subject).toContain("preparó tu portal de propietario");
    const link = new URL(rendered!.ctaUrl!);
    expect(link.origin).toBe(origin);
    expect(link.pathname).toBe("/auth/confirm");
    expect(link.searchParams.get("lang")).toBe("es-MX");
    expect(link.searchParams.get("token_hash") === payload.authTokenHash).toBe(true);
    const activation = new URL(link.searchParams.get("next") ?? "/", origin);
    const directActivation = new URL(receipt.activationUrl);
    expect(activation.pathname).toBe(directActivation.pathname);
    expect(activation.search === directActivation.search).toBe(true);
    const digest = createHash("sha256").update(activation.searchParams.get("token") ?? "").digest("hex");
    expect(digest).toBe(storedDigest);

    const wrongAccount = await unrelated.newPage();
    await signIn(wrongAccount, ownerB.email, password, "/owner");
    await openPrivateLink(wrongAccount, activation);
    const denial = capturePost(wrongAccount, `${invitationApi}/accept`);
    await wrongAccount.getByRole("button", { name: "Aceptar invitación" }).click();
    expect((await denial).status()).toBe(403);
    await expect(wrongAccount.getByText("Inicia sesión con el correo electrónico que recibió esta invitación.", { exact: true })).toBeVisible();
    expect(readInvite(receipt.invitationId).relationshipStatus).toBe("invited");

    const recipient = await invited.newPage();
    await openPrivateLink(recipient, activation);
    const signInLink = await recipient.getByRole("link", { name: "Iniciar sesión para continuar" }).getAttribute("href");
    const login = new URL(signInLink ?? "/", origin);
    expect(login.pathname).toBe("/login");
    expect(login.searchParams.get("lang")).toBe("es-MX");
    expect(login.searchParams.get("next") === `${activation.pathname}${activation.search}`).toBe(true);
    await openPrivateLink(recipient, link);
    const acceptance = capturePost(recipient, `${invitationApi}/accept`);
    await recipient.getByRole("button", { name: "Aceptar invitación" }).click();
    const accepted = await acceptance;
    expect(accepted.status()).toBe(200);
    expect(await accepted.json()).toMatchObject({ relationshipId: ownerEntityId, relationshipType: "owner_entity",
      status: "active", redirectSurface: "crecy_owner" });
    await expect(recipient.getByText("Tu portal de propietario ya está activo.", { exact: true })).toBeVisible();
    await recipient.getByRole("link", { name: "Abrir tu portal de propietario" }).click();
    await expect(recipient).toHaveURL("/owner?lang=es-MX");
    const overview = recipient.getByRole("main").locator('[lang="es-MX"]');
    const heading = overview.getByRole("heading", { name: "Resumen del propietario", exact: true });
    await expect(heading).toBeVisible();
    await expect(overview.getByText("Todavía no hay un estado de cuenta finalizado.", { exact: true })).toBeVisible();
    await recipient.reload();
    await expect(heading).toBeVisible();
    const statementHistory = overview.getByRole("link", { name: "Ver historial de estados de cuenta", exact: true });
    await expect(statementHistory).toHaveAttribute("href", "/owner/statements?lang=es-MX");
    await statementHistory.click();
    await expect(recipient).toHaveURL("/owner/statements?lang=es-MX");
    await expect(recipient.locator('[lang="es-MX"]').getByRole("heading", { name: "Historial de estados de cuenta", exact: true })).toBeVisible();
    await expect(recipient.getByText("No hay estados de cuenta finalizados", { exact: true })).toBeVisible();
    const { recipientUserId, status, invitationStatus, relationshipStatus } = readInvite(receipt.invitationId);
    expect({ recipientUserId, status, invitationStatus, relationshipStatus }).toEqual({ recipientUserId: queued.recipientUserId,
      status: "queued", invitationStatus: "accepted", relationshipStatus: "active" });

    await testInfo.attach("owner invitation readback", { contentType: "application/json", body: JSON.stringify({
      invitationId: receipt.invitationId, ownerEntityId, locale: queued.locale, queued: true,
      unrelatedOwnerDenied: true, exactInvitedIdentityActivated: true, ownerLanding: true, ownerLandingInSpanishAfterReload: true,
      ownerStatementHistoryInSpanish: true,
    }) });
  } finally {
    await Promise.all([invited.close(), unrelated.close()]);
  }
});
