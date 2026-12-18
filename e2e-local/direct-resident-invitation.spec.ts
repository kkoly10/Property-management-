import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { renderNotification } from "@/lib/notifications/templates";
import { prepareDirectResidentInvitation, sha256 } from "./direct-resident-invitation-fixture";
import { signIn } from "./maintenance-fixture";

const recordPath = "/app/leases/record";
const activatePath = "/api/v1/tenancies/activate-existing-lease";
const invitePath = "/api/v1/invitations";
const acceptPath = "/invitations/accept";
const capturePost = (page: Page, path: string) => page.waitForResponse(
  (response) => new URL(response.url()).pathname === path && response.request().method() === "POST",
);

async function openSyntheticLink(page: Page, url: URL) {
  try {
    await page.goto(url.href);
  } catch {
    throw new Error("The synthetic invitation navigation failed on the disposable app.");
  }
  expect(new URL(page.url()).pathname).toBe(acceptPath);
  expect(new URL(page.url()).searchParams.has("token_hash")).toBe(false);
}

async function acceptInvitation(page: Page, status: 200 | 403) {
  const accept = page.getByRole("button", { name: "Aceptar invitación", exact: true });
  await expect(accept).toBeEnabled();
  const captured = capturePost(page, `${invitePath}/accept`);
  await accept.click();
  const response = await captured;
  expect(response.status()).toBe(status);
  return response.json();
}

test("a first-time resident accepts the exact direct lease portal invitation in Mexican Spanish", async ({ browser, baseURL }, testInfo) => {
  const fixture = await prepareDirectResidentInvitation();
  const { organizationId, owner, renter, otherAccount, propertyId, unitId, pdf } = fixture;
  const origin = new URL(baseURL!).origin;
  const allowedOrigins = new Set([origin, new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin]);
  const contexts = await Promise.all([{}, { viewport: { width: 390, height: 844 } }, {}].map((options) =>
    browser.newContext({ ...options, baseURL })));
  const providerBefore = fixture.providerCounts();

  try {
    await Promise.all(contexts.map((context) => context.route("**/*", async (route) => {
      if (allowedOrigins.has(new URL(route.request().url()).origin)) await route.continue();
      else await route.abort();
    })));
    const [operator, resident, unrelated] = await Promise.all(contexts.map((context) => context.newPage()));
    const activated = await test.step("record the exact previously signed lease through the professional wizard", async () => {
      await signIn(operator, owner.email, owner.password, recordPath);
      await operator.getByLabel("Property", { exact: true }).selectOption(propertyId);
      await operator.getByLabel("Unit", { exact: true }).selectOption(unitId);
      await operator.locator("#household-name").fill(renter.household);
      await operator.getByLabel("First name", { exact: true }).fill(renter.firstName);
      await operator.getByLabel("Last name", { exact: true }).fill(renter.lastName);
      await operator.getByLabel("Email", { exact: true }).fill(renter.email);
      await operator.getByLabel("Start date", { exact: true }).fill(fixture.today);
      await operator.getByLabel("First recurring charge date").fill(fixture.today);
      await operator.locator("#rent-amount").fill("1200.00");
      await operator.locator("#signed-document").selectOption(pdf.versionId);
      const reviewedPdf = `/api/v1/documents/${pdf.documentId}/download?versionId=${pdf.versionId}`;
      await expect(operator.getByRole("link", { name: "Download selected PDF" })).toHaveAttribute("href", reviewedPdf);
      const downloaded = await operator.request.get(reviewedPdf);
      expect(downloaded.status()).toBe(200);
      expect(sha256(await downloaded.body())).toBe(pdf.digest);
      await operator.getByRole("button", { name: "Review tenancy", exact: true }).click();
      await expect(operator.getByText("Final review", { exact: true })).toBeVisible();
      const submission = capturePost(operator, activatePath);
      await operator.getByRole("button", { name: "Confirm and activate tenancy", exact: true }).click();
      const response = await submission;
      expect(response.status()).toBe(201);
      expect(response.request().postDataJSON()).toMatchObject({ organizationId, propertyId, unitId,
        lease: { signedDocumentId: pdf.documentId, signedDocumentVersionId: pdf.versionId } });
      await expect(operator.getByText("Tenancy activated", { exact: true })).toBeVisible();
      return await response.json() as { tenancyId: string; leaseId: string; householdId: string };
    });
    const before = fixture.readScope(activated.tenancyId);
    const exactLease = { householdId: activated.householdId, leaseId: activated.leaseId,
      possessionStatus: "active", versionId: pdf.versionId, pdfSha256: pdf.digest, applications: 0 };
    expect(before).toMatchObject({ ...exactLease, authAccounts: [], relationships: [], invitations: [], deliveries: [],
      activationAudits: 0, activationEvents: 0 });

    const portal = await test.step("invite the exact new resident and render only that private queued job", async () => {
      await operator.getByRole("link", { name: "Invite residents", exact: true }).click();
      await expect(operator).toHaveURL(`/app/residents?tenancy=${activated.tenancyId}`);
      await expect(operator.getByText(renter.email, { exact: true })).toBeVisible();
      const residentRow = operator.getByRole("listitem").filter({ hasText: renter.email });
      await residentRow.getByLabel("Invitation language", { exact: true }).selectOption("es-MX");
      const submission = capturePost(operator, invitePath);
      await residentRow.getByRole("button", { name: "Invite to portal", exact: true }).click();
      const response = await submission;
      expect(response.status()).toBe(201);
      expect(response.request().postDataJSON()).toMatchObject({ organizationId, relationshipId: before.personId,
        relationshipType: "resident_person", email: renter.email, locale: "es-MX", redirectSurface: "crecy_living" });
      const { invitationId, deliveryState, activationUrl } = await response.json() as {
        invitationId: string; deliveryState: string; activationUrl: string;
      };
      expect(deliveryState).toBe("queued");
      await expect(operator.getByText("Invitation queued", { exact: true })).toBeVisible();
      const pending = fixture.readScope(activated.tenancyId);
      expect(pending).toMatchObject({ ...exactLease, authAccounts: [{ id: expect.any(String), confirmed: false }],
        relationships: [{ id: expect.any(String), userId: pending.authAccounts[0]?.id, status: "invited" }],
        invitations: [{ id: invitationId, status: "pending", exactOwner: true, exactEmail: true }],
        deliveries: [], activationAudits: 0, activationEvents: 0 });
      const jobs = fixture.readQueuedInvitation(invitationId);
      expect(jobs).toHaveLength(1);
      const job = jobs[0];
      const { id: jobId, templateCode, locale, status, channel, recipientUserId, recipientAddress } = job;
      expect({ templateCode, locale, status, channel, recipientUserId, recipientAddress }).toEqual({
        templateCode: "resident_invitation", locale: "es-MX", status: "queued", channel: "email",
        recipientUserId: pending.authAccounts[0].id, recipientAddress: renter.email,
      });
      expect(job.payload.authTokenRequired === true).toBe(true);
      const rendered = renderNotification(job);
      if (!rendered?.ctaUrl) throw new Error("No resident invitation link could be rendered from the queued job.");
      // The renderer is the production template. No worker, Auth email hook, or external transport runs here.
      const link = new URL(rendered.ctaUrl);
      expect(link.origin).toBe(origin);
      expect(link.pathname).toBe("/auth/confirm");
      expect(link.searchParams.get("type")).toBe("magiclink");
      expect(link.searchParams.get("lang")).toBe("es-MX");
      expect(link.searchParams.get("token_hash") === job.payload.authTokenHash).toBe(true);
      const acceptance = new URL(link.searchParams.get("next") ?? "/", origin);
      expect(acceptance.origin).toBe(origin);
      expect(acceptance.pathname).toBe(acceptPath);
      expect(acceptance.searchParams.get("lang")).toBe("es-MX");
      const directActivation = new URL(activationUrl);
      expect(directActivation.pathname).toBe(acceptance.pathname);
      expect(directActivation.search === acceptance.search).toBe(true);
      expect(sha256(acceptance.searchParams.get("token") ?? "")).toBe(job.tokenSha256);
      expect(rendered.body.includes(link.href)).toBe(true);
      const syntheticReceipt = { rendering: "queued_template_local_capture", transport: "none", invitationId, jobId,
        templateCode, locale, channel, status, recipientUserId, renderedContentSha256: sha256(rendered.body),
        credentialPath: link.pathname, acceptancePath: acceptance.pathname };
      return { link, acceptance, pending, syntheticReceipt };
    });

    await test.step("keep a different verified account from accepting the resident's invitation", async () => {
      await signIn(unrelated, otherAccount.email, otherAccount.password, acceptPath);
      await openSyntheticLink(unrelated, portal.acceptance);
      expect(await acceptInvitation(unrelated, 403)).toMatchObject({ code: "INVITATION_RECIPIENT_MISMATCH" });
      await expect(unrelated.getByText("Inicia sesión con el correo electrónico que recibió esta invitación.", { exact: true })).toBeVisible();
      expect(fixture.readScope(activated.tenancyId)).toEqual(portal.pending);
    });

    const access = await test.step("verify the invited identity, accept explicitly, and download the pinned private PDF", async () => {
      await openSyntheticLink(resident, portal.acceptance);
      await expect(resident.getByRole("main")).toHaveAttribute("lang", "es-MX");
      const signIn = await resident.getByRole("link", { name: "Iniciar sesión para continuar", exact: true }).getAttribute("href");
      const signInUrl = new URL(signIn ?? "/", origin);
      expect(signInUrl.pathname).toBe("/login");
      expect(signInUrl.searchParams.get("lang")).toBe("es-MX");
      expect(signInUrl.searchParams.get("next") === `${portal.acceptance.pathname}${portal.acceptance.search}`).toBe(true);
      await openSyntheticLink(resident, portal.link);
      await expect(resident.getByRole("main")).toHaveAttribute("lang", "es-MX");
      const verified = fixture.readScope(activated.tenancyId);
      const recipientId = portal.syntheticReceipt.recipientUserId;
      expect(verified).toEqual({ ...portal.pending, authAccounts: [{ id: recipientId, confirmed: true }] });
      const receipt = { organizationId, relationshipId: before.personId, relationshipType: "resident_person",
        redirectSurface: "crecy_living", status: "active" };
      expect(await acceptInvitation(resident, 200)).toMatchObject(receipt);
      await expect(resident.getByText("Tu portal de residente ya está activo.", { exact: true })).toBeVisible();
      await resident.getByRole("link", { name: "Ir al inicio de tu portal", exact: true }).click();
      await expect(resident).toHaveURL("/home?lang=es-MX");
      const home = resident.getByRole("main").locator(':scope > [lang="es-MX"]');
      await expect(home.getByRole("heading", { name: "Te damos la bienvenida a casa.", exact: true })).toBeVisible();
      await expect(home.getByRole("heading", { name: fixture.propertyName, exact: true })).toBeVisible();
      await expect(home.getByRole("region", { name: "Saldo actual", exact: true }).getByText("USD", { exact: true })).toBeVisible();
      const checklist = home.getByRole("region", { name: "Lista para la mudanza", exact: true });
      await expect(checklist).toHaveAttribute("lang", "es-MX");
      await expect(checklist.getByText(`${fixture.propertyName} · Unidad Direct Suite`, { exact: true })).toBeVisible();
      await expect(checklist.locator("time")).toHaveAttribute("datetime", fixture.today);
      await expect(checklist.getByText("Fecha por confirmar", { exact: true })).toBeVisible();

      const accepted = fixture.readScope(activated.tenancyId);
      expect(accepted).toMatchObject({ ...exactLease, personId: before.personId,
        authAccounts: [{ id: recipientId, confirmed: true }], relationships: [{ ...portal.pending.relationships[0], status: "active" }],
        invitations: [{ ...portal.pending.invitations[0], status: "accepted" }],
        deliveries: [{ id: expect.any(String), userId: recipientId, versionId: pdf.versionId }],
        activationAudits: 1, activationEvents: 1 });
      const documents = "/documents?lang=es-MX";
      const homeDocuments = home.getByRole("link", { name: "Documentos", exact: true });
      await expect(homeDocuments).toHaveAttribute("href", documents);
      await homeDocuments.click();
      await expect(resident).toHaveURL(documents);
      await expect(resident.getByRole("main").getByRole("heading", { name: "Documentos", exact: true })).toBeVisible();
      const delivered = resident.getByRole("region", { name: "Documentos entregados" });
      const deliveryId = accepted.deliveries[0].id;
      const exact = `/documents?delivery=${deliveryId}&lang=es-MX`;
      const delivery = delivered.getByRole("link", { name: pdf.title, exact: true });
      await expect(delivery).toHaveAttribute("href", exact);
      await delivery.click();
      await expect(resident).toHaveURL(exact);
      await expect(delivered.getByRole("heading", { name: pdf.title, exact: true })).toBeVisible();
      const download = `/api/v1/document-deliveries/${deliveryId}/download`;
      await expect(delivered.getByRole("link", { name: "Descargar", exact: true })).toHaveAttribute("href", download);
      const original = await resident.request.get(download);
      expect(original.status()).toBe(200);
      expect(sha256(await original.body())).toBe(pdf.digest);
      const pinned = `${download}?version=${pdf.versionId}`;
      const opened = await resident.request.get(pinned);
      expect(opened.status()).toBe(200);
      expect(sha256(await opened.body())).toBe(pdf.digest);
      const denied = await unrelated.request.get(pinned, { maxRedirects: 0 });
      expect(denied.status()).toBe(404);
      expect(denied.headers().location).toBeUndefined();
      await unrelated.goto(exact);
      await expect(unrelated.getByText("La entrega no está disponible", { exact: true })).toBeVisible();
      await expect(unrelated.getByText(pdf.title, { exact: true })).toHaveCount(0);
      await expect(unrelated.getByRole("link", { name: "Descargar", exact: true })).toHaveCount(0);

      const back = resident.getByRole("link", { name: "Volver al registro de documentos", exact: true });
      await expect(back).toHaveAttribute("href", documents);
      await back.click();
      await expect(resident).toHaveURL(documents);
      await resident.goto(`${documents}&after=resident_person.${randomUUID()}`);
      await expect(resident.getByText("Esta página de documentos no está disponible", { exact: true })).toBeVisible();
      const recover = resident.getByRole("link", { name: "Volver a la primera página", exact: true });
      await expect(recover).toHaveAttribute("href", documents);
      await recover.click();
      await expect(resident).toHaveURL(documents);
      const participant = resident.getByRole("link", { name: "Contratos de renta para firmar", exact: true });
      await expect(participant).toHaveAttribute("href", "/documents/agreements?lang=es-MX");
      await participant.click();
      await expect(resident).toHaveURL("/documents/agreements?lang=es-MX");
      await expect(resident.getByRole("heading", { name: "Contratos de arrendamiento", exact: true })).toBeVisible();
      await unrelated.goto("/home?lang=es-MX");
      await expect(unrelated.getByRole("heading", { name: "Te damos la bienvenida a casa.", exact: true })).toBeVisible();
      await expect(unrelated.getByRole("region", { name: "Lista para la mudanza", exact: true })).toHaveCount(0);
      expect(fixture.readScope(activated.tenancyId)).toEqual(accepted);
      expect(fixture.readQueuedInvitation(portal.syntheticReceipt.invitationId).map(({ status }) => status)).toEqual(["queued"]);
      return { ...accepted, downloadStatus: opened.status(), unrelatedDownloadStatus: denied.status(),
        moveInChecklist: { locale: "es-MX", tenancyStart: fixture.today, status: "unplanned", unrelatedVisible: false },
        documents: { locale: "es-MX", deliveryId, versionId: pdf.versionId, sha256: pdf.digest, originalDownloadStatus: original.status(),
          exactHistory: true, unrelatedHistoryDenied: true, staleCursorRecovered: true, participantAgreementLocale: "es-MX" } };
    });

    const providerAfter = fixture.providerCounts();
    expect(providerAfter).toEqual(providerBefore);
    await writeFile(testInfo.outputPath("direct-resident-invitation-evidence.json"), JSON.stringify({
      postgres: fixture.postgres, tenancyId: activated.tenancyId, before, pending: portal.pending, access,
      syntheticReceipt: portal.syntheticReceipt, providerBefore, providerAfter,
    }, null, 2), { mode: 0o600 });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
