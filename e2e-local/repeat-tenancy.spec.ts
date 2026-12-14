import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { signIn } from "./maintenance-fixture";
import { prepareRepeatTenancy, type RecordedEpisode } from "./repeat-tenancy-fixture";

const newLease = "/app/leases/record";
const activationPath = "/api/v1/tenancies/activate-existing-lease";
const manualPaymentPath = "/api/v1/manual-payments";
const closeout = (tenancyId: string) => `/app/tenancies/${tenancyId}/closeout`;
const money = (minor: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(minor / 100);
const capturePost = (page: Page, path: string) => page.waitForResponse(
  (response) => new URL(response.url()).pathname === path && response.request().method() === "POST",
);
const deliveryPath = (id: string, version: string) => `/api/v1/document-deliveries/${id}/download?version=${version}`;
type ConnectedEpisode = RecordedEpisode & { chargeId: string; deliveryId: string; receiptDocumentId: string };

async function verifyExactFile(page: Page, path: string, digest: string) {
  const downloaded = await page.request.get(path);
  expect(downloaded.ok()).toBe(true);
  expect(createHash("sha256").update(await downloaded.body()).digest("hex")).toBe(digest);
}

async function reviewActivation(page: Page, start: string) {
  await page.getByLabel("Start date", { exact: true }).fill(start);
  await page.getByLabel("First recurring charge date").fill(start);
  await page.getByRole("button", { name: "Review tenancy", exact: true }).click();
  await expect(page.getByText("Final review", { exact: true })).toBeVisible();
}

async function submitActivation(page: Page, start: string) {
  await reviewActivation(page, start);
  const captured = capturePost(page, activationPath);
  await page.getByRole("button", { name: "Confirm and activate tenancy", exact: true }).click();
  return captured;
}

async function recoverActivation(page: Page, start: string, fixture: Awaited<ReturnType<typeof prepareRepeatTenancy>>) {
  await reviewActivation(page, start);
  const intercepted: { key?: string; body?: string | null; receipt?: RecordedEpisode } = {};
  await page.route(`**${activationPath}`, async (route) => {
    const committed = await route.fetch();
    expect(committed.status(), await committed.text()).toBe(201);
    intercepted.key = route.request().headers()["idempotency-key"];
    intercepted.body = route.request().postData();
    intercepted.receipt = await committed.json();
    await route.abort("failed");
  }, { times: 1 });
  await page.getByRole("button", { name: "Confirm and activate tenancy", exact: true }).click();
  await expect(page.getByText("Activation could not be confirmed", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Scanned signed lease version", { exact: true })).toBeDisabled();
  if (!intercepted.key || !intercepted.receipt || !intercepted.body) throw new Error("The first activation never committed.");
  const committed = fixture.activationEvidence(intercepted.key);
  expect(committed).toEqual({ tenancies: 1, leases: 1, schedules: 1, leaseAudits: 1, receipt: intercepted.receipt });

  const captured = capturePost(page, activationPath);
  await page.getByRole("button", { name: "Confirm activation", exact: true }).click();
  const confirmed = await captured;
  expect(confirmed.status(), await confirmed.text()).toBe(201);
  expect(confirmed.request().headers()["idempotency-key"]).toBe(intercepted.key);
  expect(confirmed.request().postData()).toBe(intercepted.body);
  expect(await confirmed.json()).toEqual(intercepted.receipt);
  expect(fixture.activationEvidence(intercepted.key)).toEqual(committed);
  return confirmed;
}

async function readHandoverSubmission(request: Request) {
  const action = request.headers()["next-action"];
  const contentType = request.headers()["content-type"];
  const body = request.postDataBuffer();
  if (!action || !contentType?.startsWith("multipart/form-data;") || !body) throw new Error("The handover action lacked form data.");
  const form = await new Response(new Uint8Array(body), { headers: { "content-type": contentType } }).formData();
  const fields = Array.from(form.entries(), ([name, value]) => {
    if (typeof value !== "string") throw new Error("The handover action unexpectedly contained a file.");
    return [name, value];
  });
  return { action, fields };
}

async function recoverHandover(page: Page, baseURL: string, tenancyId: string, date: string, condition: string,
  fixture: Awaited<ReturnType<typeof prepareRepeatTenancy>>) {
  const path = `/app/tenancies/${tenancyId}/move-in`;
  const actionUrl = (url: URL) => url.origin === baseURL && url.pathname === path;
  const isHandover = (request: Request) => request.method() === "POST" && request.headers()["next-action"] && actionUrl(new URL(request.url()));
  const before = fixture.handoverEvidence(tenancyId);
  expect(before).toMatchObject({ handover: null, event: null, events: 0, audits: 0, outbox: 0 });
  let intercepted = false;
  let submitted: Awaited<ReturnType<typeof readHandoverSubmission>> | undefined;
  let committed: ReturnType<typeof fixture.handoverEvidence> | undefined;
  const loseFirstResponse = async (route: Route) => {
    if (intercepted || !isHandover(route.request())) return route.fallback();
    intercepted = true;
    try {
      submitted = await readHandoverSubmission(route.request());
      const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
      expect(upstream.status()).toBe(200);
      committed = fixture.handoverEvidence(tenancyId);
      expect(committed).toMatchObject({ terms: before.terms, handover: { state: "handed_over", version: 1, date, keys: 2, condition },
        event: { operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), actorId: fixture.owner.id, action: "handover", date,
          digest: expect.stringMatching(/^[0-9a-f]{64}$/), receipt: { tenancyId, version: 1, state: "handed_over" } },
        events: 1, audits: 1, outbox: 1 });
    } finally {
      await route.abort("connectionreset");
    }
  };
  const confirm = page.getByRole("button", { name: "Confirm keys and condition", exact: true });
  const retry = page.getByRole("button", { name: "Retry same handover", exact: true });
  await page.route(actionUrl, loseFirstResponse);
  try {
    await confirm.click();
    await expect(page.getByRole("alert").filter({ hasText: "The handover could not be confirmed." })).toBeVisible();
    await expect(retry).toBeFocused();
    await expect(confirm).toBeDisabled();
    await expect(page.getByLabel("Actual handover date")).toHaveValue(date);
    await expect(page.getByLabel("Condition checklist reference or brief summary")).toBeDisabled();
    const readback = page.getByRole("link", { name: "Check handover record", exact: true });
    await expect(readback).toHaveAttribute("href", `${path}#physical-handover`);
    const popup = page.waitForEvent("popup");
    await readback.click();
    const checked = await popup;
    try {
      await expect(checked).toHaveURL(`${path}#physical-handover`);
      await expect(checked.locator("#physical-handover").getByText(`Actual handover ${date}`, { exact: true })).toBeVisible();
    } finally {
      await checked.close();
    }
    await expect(confirm).toBeDisabled();
  } finally {
    await page.unroute(actionUrl, loseFirstResponse);
  }
  if (!submitted || !committed) throw new Error("The original handover did not commit before its response was lost.");
  const replayResponse = page.waitForResponse((response) => Boolean(isHandover(response.request())));
  await retry.click();
  const replay = await replayResponse;
  expect(replay.status()).toBe(200);
  expect(await readHandoverSubmission(replay.request())).toEqual(submitted);
  await expect(confirm).toHaveCount(0);
  expect(fixture.handoverEvidence(tenancyId)).toEqual(committed);
  return { exactSubmissionReplay: true, version: 1, events: committed.events, audits: committed.audits, outbox: committed.outbox,
    exactReadback: true, signedTermsAndSchedulePreserved: true };
}

async function recordHandover(page: Page, baseURL: string, tenancyId: string, start: string, index: number,
  fixture: Awaited<ReturnType<typeof prepareRepeatTenancy>>) {
  await page.getByRole("link", { name: "Move-in handover" }).click();
  await expect(page).toHaveURL(`/app/tenancies/${tenancyId}/move-in`);
  await expect(page.getByText("No handover recorded", { exact: true })).toBeVisible();
  await page.getByLabel("Actual handover date").fill(start);
  await page.getByLabel("Keys or access devices transferred").fill("2");
  const condition = `Fixture condition record ${index + 1}`;
  await page.getByLabel("Condition checklist reference or brief summary").fill(condition);
  await page.getByRole("checkbox", { name: "I reviewed the lease and rent schedule. This move-in record keeps the existing dates." }).check();
  let recovery: Awaited<ReturnType<typeof recoverHandover>> | null = null;
  if (index === 0) recovery = await recoverHandover(page, baseURL, tenancyId, start, condition, fixture);
  else await page.getByRole("button", { name: "Confirm keys and condition" }).click();
  await expect(page.getByText("Handover confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText(`Actual handover ${start}`, { exact: true })).toBeVisible();
  await expect(page.getByText("Keys or access devices transferred 2", { exact: true })).toBeVisible();
  return recovery;
}

type HandbackRecovery = { sameRequest: boolean; version: number; audits: number; outbox: number; termsAndLedgerUnchanged: boolean };

async function recordHandback(page: Page, tenancyId: string, date: string,
  recovery?: { baseURL: string; fixture: Awaited<ReturnType<typeof prepareRepeatTenancy>> }): Promise<HandbackRecovery | null> {
  await page.getByRole("link", { name: "Back to tenancy" }).click();
  await expect(page).toHaveURL(closeout(tenancyId));
  await page.getByLabel("Actual handback date").fill(date);
  await page.getByRole("checkbox", { name: "I confirm the household has returned possession on the date above." }).check();
  const submit = page.getByRole("button", { name: "Record handback", exact: true });
  const routePath = `/api/v1/tenancies/${tenancyId}/closeout`;
  let recovered: HandbackRecovery | undefined;
  let expectedReplay: { body: string; receipt: unknown } | undefined;
  const observe = recovery ? () => recovery.fixture.handbackEvidence(tenancyId) : null;

  if (recovery && observe) {
    const before = observe();
    expect(before).toMatchObject({ tenancyStatus: "active", scheduleState: "active", closeout: null, receipts: [], audits: 0, outbox: 0 });
    const match = (url: URL) => url.origin === recovery.baseURL && url.pathname === routePath;
    let intercepted = false;
    const loseFirstResponse = async (route: Route) => {
      if (intercepted || route.request().method() !== "POST") return route.fallback();
      intercepted = true;
      try {
        const body = route.request().postData();
        if (!body) throw new Error("The handback request body is missing.");
        const request = JSON.parse(body);
        expect(request).toMatchObject({ organizationId: recovery.fixture.organizationId, expectedActorId: recovery.fixture.owner.id,
          expectedVersion: 0, idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/), action: "record_return", effectiveOn: date, returnConfirmed: true });
        const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(upstream.status()).toBe(200);
        const receipt = await upstream.json();
        expect(receipt).toEqual({ tenancyId, version: 1, state: "returned", returnedOn: date, plannedReturnOn: null });
        const committed = observe();
        expect(committed).toEqual({ preserved: before.preserved, tenancyStatus: "closed", scheduleState: "ended", nextRun: null,
          closeout: { version: 1, date, state: "returned", actorId: recovery.fixture.owner.id }, audits: 1, outbox: 1,
          receipts: [{ key: request.idempotencyKey, actorId: recovery.fixture.owner.id, result: receipt }] });
        expectedReplay = { body, receipt };
        recovered = { sameRequest: true, version: 1, audits: committed.audits, outbox: committed.outbox, termsAndLedgerUnchanged: true };
      } finally {
        await route.abort("connectionreset");
      }
    };
    await page.route(match, loseFirstResponse);
    try {
      await submit.click();
      await expect(page.getByRole("alert").filter({ hasText: "The handback could not be confirmed." })).toBeVisible();
      await expect(page.getByRole("button", { name: "Retry same handback", exact: true })).toBeFocused();
      await expect(page.getByLabel("Actual handback date")).toHaveValue(date);
      await expect(submit).toBeDisabled();
      const readback = page.getByRole("link", { name: "Check recorded handback", exact: true });
      const path = `${closeout(tenancyId)}#returned-possession`;
      await expect(readback).toHaveAttribute("href", path);
      const popup = page.waitForEvent("popup");
      await readback.click();
      const checked = await popup;
      try {
        await expect(checked).toHaveURL(path);
        await expect(checked.locator("#returned-possession").getByText(date, { exact: true })).toBeVisible();
      } finally {
        await checked.close();
      }
    } finally {
      await page.unroute(match, loseFirstResponse);
    }
    if (!expectedReplay) throw new Error("No handback committed before the original response was dropped.");
  }

  const beforeReplay = expectedReplay ? observe?.() : null;
  const captured = capturePost(page, routePath);
  await (expectedReplay ? page.getByRole("button", { name: "Retry same handback", exact: true }) : submit).click();
  const response = await captured;
  expect(response.status(), await response.text()).toBe(200);
  const receipt = await response.json();
  expect(receipt).toMatchObject({ tenancyId, state: "returned", returnedOn: date });
  if (expectedReplay) {
    expect(response.request().postData()).toBe(expectedReplay.body);
    expect(receipt).toEqual(expectedReplay.receipt);
    expect(observe?.()).toEqual(beforeReplay);
  }
  await expect(page.getByText("Possession returned", { exact: true }).first()).toBeVisible();
  await expect(submit).toHaveCount(0);
  return recovered ?? null;
}

test("three households use one unit in order while former residents retain their own signed evidence and receipts", async ({ page, browser, baseURL }, testInfo) => {
  if (!baseURL) throw new Error("The repeat-tenancy fixture requires a disposable app URL.");
  const fixture = await prepareRepeatTenancy();
  const visitorContext = await browser.newContext({ baseURL });
  const visitor = await visitorContext.newPage();
  const residentContexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  const listing = `/l/${fixture.publicId}`;
  const listingEditor = `/app/rentals/${fixture.unitId}/listing`;
  const listingStates: number[] = [];
  const deniedActivation: number[] = [];
  const deniedListing: number[] = [];
  let recoveredCommittedHandover: Awaited<ReturnType<typeof recordHandover>> = null;
  let recoveredCommittedHandback: Awaited<ReturnType<typeof recordHandback>> = null;

  const expectListing = async (status: number, futureDate?: string) => {
    const response = await visitor.goto(listing);
    expect(response?.status()).toBe(status);
    listingStates.push(status);
    const title = visitor.getByRole("heading", { name: fixture.title, exact: true });
    if (status === 200) {
      await expect(title).toBeVisible();
      if (futureDate) await expect(visitor.locator(`time[datetime="${futureDate}"]`)).toBeVisible();
    } else {
      await expect(title).toHaveCount(0);
    }
  };

  try {
    await expectListing(200);
    await signIn(page, fixture.owner.email, fixture.owner.password, newLease);
    const results: ConnectedEpisode[] = [];
    const inspections: ReturnType<typeof fixture.recordEpisodeInspection>[] = [];
    for (const [index, episode] of fixture.episodes.entries()) {
      const previousReturn = fixture.episodes[index - 1]?.returned;
      const active = await test.step(`review the distinct signed lease and record handover ${index + 1}`, async () => {
        if (index > 0) await page.goto(newLease);
        await page.getByLabel("Property", { exact: true }).selectOption(fixture.propertyId);
        await page.getByLabel("Unit", { exact: true }).selectOption(fixture.unitId);
        await page.locator("#household-name").fill(episode.person.household);
        await page.getByLabel("First name", { exact: true }).fill(episode.person.name);
        await page.getByLabel("Last name", { exact: true }).fill("Fixture");
        await page.getByLabel("Email", { exact: true }).fill(episode.person.email);
        await page.locator("#rent-amount").fill((episode.rent / 100).toFixed(2));
        await page.locator("#signed-document").selectOption(episode.pdf.versionId);
        const pdfPath = `/api/v1/documents/${episode.pdf.documentId}/download?versionId=${episode.pdf.versionId}`;
        await expect(page.getByRole("link", { name: "Download selected PDF" })).toHaveAttribute("href", pdfPath);
        await verifyExactFile(page, pdfPath, episode.pdf.digest);
        if (previousReturn) {
          const blocked = await submitActivation(page, previousReturn);
          expect(blocked.status()).toBe(409);
          expect(await blocked.json()).toMatchObject({ error: expect.stringContaining("previous household’s recorded possession") });
          await expect(page.getByText(/Choose a start after its handback date/)).toBeVisible();
          expect(fixture.trace().episodes).toHaveLength(index);
          deniedActivation.push(blocked.status());
        }
        const activation = index === 0 ? await recoverActivation(page, episode.start, fixture) : await submitActivation(page, episode.start);
        expect(activation.status(), await activation.text()).toBe(201);
        expect(activation.request().postDataJSON()).toMatchObject({ lease: { startDate: episode.start,
          signedDocumentId: episode.pdf.documentId, signedDocumentVersionId: episode.pdf.versionId } });
        const recorded: RecordedEpisode = await activation.json();
        expect(recorded).toMatchObject({ possessionStatus: "active", signedDocumentVersionId: episode.pdf.versionId });
        await expect(page.getByText("Tenancy activated", { exact: true })).toBeVisible();
        await expectListing(404);
        if (index === 0) {
          await page.goto(listingEditor);
          const publication = capturePost(page, "/api/v1/rental-listings/status");
          await page.getByRole("button", { name: "Publish share link" }).click();
          const response = await publication;
          expect(response.status()).toBe(422);
          expect(await response.json()).toMatchObject({ error: expect.stringContaining("advertised date overlaps a tenancy") });
          deniedListing.push(response.status());
          await page.goto(closeout(recorded.tenancyId));
        } else {
          await page.getByRole("link", { name: "Tenancy closeout" }).click();
        }
        const recovery = await recordHandover(page, baseURL, recorded.tenancyId, episode.start, index, fixture);
        if (recovery) recoveredCommittedHandover = recovery;
        return recorded;
      });

      const scoped = fixture.connectAndCharge(active, episode.person, episode.start);
      const payment = await fixture.recordPayment(active.tenancyId, scoped.chargeId, episode.paid);
      results.push({ ...active, ...scoped, receiptDocumentId: payment.receiptDocumentId });
      inspections.push(fixture.recordEpisodeInspection(active, episode.person, episode.returned ?? episode.start,
        episode.returned ? "move_out" : "move_in"));

      if (episode.returned) {
        const returnedOn = episode.returned;
        await test.step(`record actual handback ${index + 1} and republish the same listing for a future date`, async () => {
          const recovery = await recordHandback(page, active.tenancyId, returnedOn, index === 1 ? { baseURL, fixture } : undefined);
          if (recovery) recoveredCommittedHandback = recovery;
          await expectListing(404);
          await page.goto(listingEditor);
          const available = fixture.futureDates[index];
          const availableOn = page.getByLabel("Available on");
          const publish = page.getByRole("button", { name: "Publish share link" });
          const previouslySaved = await availableOn.inputValue();
          await expect(publish).toBeEnabled();
          await expect(async () => {
            await availableOn.fill(previouslySaved);
            await availableOn.fill(available);
            await expect(publish).toBeDisabled({ timeout: 1_000 });
          }).toPass({ timeout: 10_000 });
          const saving = capturePost(page, "/api/v1/rental-listings");
          await page.getByRole("button", { name: "Save draft" }).click();
          const saved = await saving;
          expect(saved.status()).toBe(200);
          expect(saved.request().postDataJSON()).toMatchObject({ details: { availableOn: available } });
          await expect(page.getByText(/^Listing draft saved/)).toBeVisible();
          const publication = capturePost(page, "/api/v1/rental-listings/status");
          await publish.click();
          const response = await publication;
          expect(response.ok()).toBe(true);
          expect(await response.json()).toMatchObject({ publicId: fixture.publicId, status: "published" });
          await expectListing(200, available);
        });
      }
    }

    await test.step("reopen former households’ recorded PDFs from the property’s possession history", async () => {
      const propertyHistory = `/app/properties/${fixture.propertyId}?tenancyView=history#residents`;
      for (const [index, episode] of fixture.episodes.entries()) {
        if (!episode.returned) continue;
        await page.goto(propertyHistory);
        const tenancy = page.getByRole("listitem").filter({ hasText: episode.person.household });
        await expect(tenancy.getByText(`Handback recorded ${episode.returned}`, { exact: true })).toBeVisible();
        const detail = tenancy.getByRole("link", { name: "View closeout", exact: true });
        await expect(detail).toHaveAttribute("href", closeout(results[index].tenancyId));
        await detail.click();
        const pdfPath = `/api/v1/documents/${episode.pdf.documentId}/download?versionId=${episode.pdf.versionId}`;
        const signed = page.getByRole("link", { name: "Download recorded lease PDF", exact: true });
        await expect(signed).toHaveAttribute("href", pdfPath);
        await verifyExactFile(page, pdfPath, episode.pdf.digest);
      }
    });

    await test.step("read exact receipts and signed documents through separate resident sessions", async () => {
      for (const [index, episode] of fixture.episodes.entries()) {
        const context = await browser.newContext({ baseURL });
        residentContexts.push(context);
        const resident = await context.newPage();
        const record = results[index];
        await signIn(resident, episode.person.email, episode.person.password, "/home");
        if (episode.returned) {
          const history = resident.getByRole("region", { name: "Past tenancy balances" });
          await expect(history.getByRole("listitem")).toHaveCount(1);
          await expect(history.getByText(money(episode.rent - episode.paid), { exact: true })).toBeVisible();
        } else {
          await expect(resident.getByRole("region", { name: "Past tenancy balances" })).toHaveCount(0);
        }
        const payments = resident.getByRole("region", { name: "Recent payments" });
        const receipt = payments.getByRole("link", { name: "Receipt", exact: true });
        await expect(receipt).toHaveCount(1);
        await expect(receipt).toHaveAttribute("href", `/receipts/${record.receiptDocumentId}?from=resident-home`);
        await receipt.click();
        await expect(resident.getByRole("heading", { name: "Payment receipt", exact: true })).toBeVisible();
        await expect(resident.getByText(episode.person.household, { exact: true })).toBeVisible();
        await expect(resident.getByText(money(episode.paid), { exact: true }).first()).toBeVisible();
        await resident.getByRole("link", { name: "Back", exact: true }).click();
        await expect(resident).toHaveURL("/home");
        await resident.goto("/documents");
        const documents = resident.getByRole("region", { name: "Delivered documents" });
        await expect(documents.getByRole("heading", { name: episode.pdf.title, exact: true })).toBeVisible();
        const download = documents.getByRole("link", { name: "Download", exact: true });
        await expect(download).toHaveCount(1);
        await expect(download).toHaveAttribute("href", `/api/v1/document-deliveries/${record.deliveryId}/download`);
        await verifyExactFile(resident, deliveryPath(record.deliveryId, episode.pdf.versionId), episode.pdf.digest);

        if (!episode.returned) {
          for (const prior of results.slice(0, index)) {
            const denied = await resident.request.get(deliveryPath(prior.deliveryId, prior.signedDocumentVersionId));
            expect(denied.status()).toBe(404);
            await resident.goto(`/receipts/${prior.receiptDocumentId}`);
            await expect(resident.getByText("Receipt unavailable", { exact: true })).toBeVisible();
            await expect(resident.getByRole("heading", { name: "Payment receipt", exact: true })).toHaveCount(0);
          }
        }
      }
    });

    await test.step("keep the exact finalized condition reports private across all three household episodes", async () => {
      const register = "/home/inspections";
      const reportPath = (deliveryId: string) => `${register}?inspection=${deliveryId}`;
      const before = fixture.trace();
      const access: { recipient: number; report: number; available: boolean }[] = [];
      for (const [index, episode] of fixture.episodes.entries()) {
        const resident = residentContexts[index].pages()[0];
        const ownReport = inspections[index];
        await resident.goto("/home");
        await resident.getByRole("link", { name: "Condition inspections", exact: true }).click();
        await expect(resident).toHaveURL(register);
        const reports = resident.getByRole("heading", { name: "Shared reports", exact: true }).locator("..");
        const deliveryLinks = reports.locator(`a[href^="${register}?inspection="]`);
        await expect(deliveryLinks).toHaveCount(1);
        await expect(deliveryLinks).toHaveAttribute("href", reportPath(ownReport.deliveryId));
        await deliveryLinks.click();
        await expect(resident).toHaveURL(reportPath(ownReport.deliveryId));
        await expect(resident.getByRole("heading", {
          name: episode.returned ? "Move-out inspection" : "Move-in inspection", exact: true,
        })).toBeVisible();
        await expect(resident.getByText(ownReport.finding, { exact: true })).toBeVisible();
        await expect(resident.getByText(ownReport.receipt.notes, { exact: true })).toBeVisible();
        await expect(resident.getByText(ownReport.comment, { exact: true })).toBeVisible();
        await expect(resident.getByText(episode.returned ? "Disagreement recorded" : "Receipt acknowledged", { exact: true })).toBeVisible();
        expect(fixture.readResidentInspection(episode.person.id, ownReport.deliveryId)).toMatchObject({
          deliveryId: ownReport.deliveryId, notes: ownReport.receipt.notes, decision: ownReport.decision, comment: ownReport.comment,
        });
        access.push({ recipient: index + 1, report: index + 1, available: true });

        for (const [otherIndex, deniedReport] of inspections.entries()) {
          if (otherIndex === index) continue;
          await resident.goto(reportPath(deniedReport.deliveryId));
          await expect(resident.getByText("This inspection is unavailable.", { exact: true })).toBeVisible();
          await expect(resident.getByText(deniedReport.receipt.notes, { exact: true })).toHaveCount(0);
          await expect(resident.getByText(deniedReport.comment, { exact: true })).toHaveCount(0);
          await expect(resident.getByRole("button", { name: "Acknowledge receipt", exact: true })).toHaveCount(0);
          await expect(resident.getByRole("button", { name: "Record disagreement", exact: true })).toHaveCount(0);
          await expect(deliveryLinks).toHaveCount(1);
          await expect(deliveryLinks).toHaveAttribute("href", reportPath(ownReport.deliveryId));
          expect(fixture.readResidentInspection(episode.person.id, deniedReport.deliveryId)).toBeNull();
          access.push({ recipient: index + 1, report: otherIndex + 1, available: false });
        }
      }
      expect(access.filter(({ available }) => available)).toHaveLength(3);
      expect(access.filter(({ available }) => !available)).toHaveLength(6);
      for (const inspection of inspections) {
        expect(fixture.readEpisodeInspection(inspection.inspectionId)).toEqual(inspection.receipt);
      }
      expect(fixture.trace()).toEqual(before);

      await testInfo.attach("repeat-tenancy-inspection-isolation", {
        contentType: "application/json",
        body: JSON.stringify({
          unitId: fixture.unitId, handovers: before.handovers, handbacks: before.handbacks, overlaps: before.overlaps,
          reports: inspections.map((inspection) => ({
            tenancyId: inspection.receipt.tenancyId, inspectionId: inspection.inspectionId, deliveryId: inspection.deliveryId,
            recipientId: inspection.receipt.deliveries[0].recipientId, relationshipId: inspection.receipt.deliveries[0].relationshipId,
            version: inspection.receipt.version, decision: inspection.decision, purpose: inspection.receipt.purpose,
          })),
          access, immutableReportAndResponseReceipts: true, tenancyAndScheduleTraceUnchanged: true,
        }),
      });
    });

    const former = results[0];
    const last = results.at(-1)!;
    const formerEpisode = fixture.episodes[0];
    const finalAmount = formerEpisode.rent - formerEpisode.paid;
    await test.step("open only the first former balance before recording its final check", async () => {
      await page.goto("/app/payments");
      const balances = page.locator("#resident-balances");
      const formerPath = `/app/payments?balanceTenancy=${former.tenancyId}#resident-balances`;
      const laterBalances = fixture.episodes.slice(1).map(({ rent, paid }) => money(rent - paid));
      for (const amount of laterBalances) await expect(balances.getByText(amount, { exact: true })).toBeVisible();
      await balances.locator(`a[href="${formerPath}"]`).click();
      await expect(page).toHaveURL(formerPath);
      await expect(balances.getByText("Unit Repeat Suite · Former tenancy", { exact: true })).toHaveCount(1);
      await expect(balances.getByText(money(finalAmount), { exact: true })).toBeVisible();
      for (const amount of laterBalances) await expect(balances.getByText(amount, { exact: true })).toHaveCount(0);
    });

    const finalReceipt = await test.step("record the former household's final external check after the incoming handover", async () => {
      const evidence = await fixture.storeFinalCheckEvidence();
      const externalReference = "SYNTHETIC-FINAL-CHECK-AFTER-HANDBACK";
      await page.goto("/app/payments");
      await page.getByRole("link", { name: "Record payment", exact: true }).first().click();
      const tenancy = page.getByLabel("Resident and home");
      const evidencePicker = page.getByLabel("Scanned-clean evidence");
      await tenancy.selectOption(former.tenancyId);
      await expect(tenancy.locator("option:checked")).toHaveText(/Ana fixture household .* Former tenancy$/);
      await expect(page.getByText(`${money(finalAmount)} remaining`)).toBeVisible();
      await page.getByLabel("Method", { exact: true }).selectOption("check");
      await page.getByLabel("Amount (USD)", { exact: true }).fill((finalAmount / 100).toFixed(2));
      await page.getByLabel("External reference", { exact: true }).fill(externalReference);
      await page.getByLabel("Reason", { exact: true }).fill("Final check already received after the household returned possession.");
      await evidencePicker.selectOption(evidence.documentId);
      await page.locator(`#allocation-${former.chargeId}`).fill((finalAmount / 100).toFixed(2));
      await page.getByRole("button", { name: "Review payment", exact: true }).click();
      await expect(page.getByText("Final review", { exact: true })).toBeVisible();
      type CheckReceipt = { paymentId: string; receiptDocumentId: string; publicReference: string; reconciliationStatus: string };
      const alternateId = fixture.createAlternateWorkspace();
      const switcher = await page.context().newPage();
      await switcher.goto("/app");
      async function selectWorkspace(organizationId: string) {
        const chooser = switcher.getByTestId("organization-context-unselected");
        const options = await chooser.isVisible() ? chooser : switcher.getByTestId("organization-switcher-options");
        await options.locator(`button[name="organizationId"][value="${organizationId}"]`).click();
        await expect(switcher.getByTestId("organization-switcher")).toHaveAttribute("data-active-organization-id", organizationId);
      }

      const attempts: { key: string; body: string; actor: string; status: number; response: unknown }[] = [];
      const intercepted = `**${manualPaymentPath}`;
      let dropped = false;
      await page.route(intercepted, async (route) => {
        const request = route.request();
        const upstream = await route.fetch({ maxRetries: 0 });
        attempts.push({ key: request.headers()["idempotency-key"] ?? "", body: request.postData() ?? "",
          actor: request.headers()["x-crecy-expected-actor-id"] ?? "", status: upstream.status(), response: await upstream.json() });
        if (!dropped && upstream.status() === 201) {
          dropped = true;
          await route.fulfill({ status: 502, json: { error: "Synthetic gateway interruption after commit" } });
        } else await route.fulfill({ response: upstream });
      });
      const confirm = page.getByRole("button", { name: "Confirm and record payment", exact: true });
      const retry = page.getByRole("button", { name: "Retry payment confirmation", exact: true });
      const unconfirmed = page.getByText("Payment outcome unconfirmed", { exact: true });
      const denied = page.getByText("The signed-in account or workspace changed. Return to the original account and workspace to continue.", { exact: true });
      let receipt: CheckReceipt;
      try {
        await selectWorkspace(alternateId);
        const before = fixture.handbackEvidence(former.tenancyId).preserved;
        await confirm.click();
        await expect(page.getByText("Payment stopped", { exact: true })).toBeVisible();
        await expect(denied).toBeVisible();
        expect(attempts).toHaveLength(1);
        expect(attempts[0]).toMatchObject({ status: 409, actor: fixture.owner.id, response: { code: "REVIEW_SCOPE_CHANGED" } });
        expect(attempts[0].key).toMatch(/^[0-9a-f-]{36}$/);
        const readOperation = () => fixture.manualPaymentOperationEvidence(attempts[0].key, alternateId, externalReference);
        expect(readOperation()).toEqual({ operations: [], payments: 0, journals: 0, receipts: 0, allocations: 0, auditCount: 0, outboxCount: 0 });
        expect(fixture.handbackEvidence(former.tenancyId).preserved).toEqual(before);

        await selectWorkspace(fixture.organizationId);
        await confirm.click();
        await expect(unconfirmed).toBeVisible();
        await expect(evidencePicker).toBeDisabled();
        expect(attempts.map(({ status }) => status)).toEqual([409, 201]);
        receipt = attempts[1].response as CheckReceipt;
        const committed = readOperation();
        expect(committed).toEqual({ operations: [{ organizationId: fixture.organizationId, actorId: fixture.owner.id, status: 201, receipt }],
          payments: 1, journals: 1, receipts: 1, allocations: 1, auditCount: 3, outboxCount: 4 });
        const posted = fixture.readManualPayment(receipt.paymentId);

        await selectWorkspace(alternateId);
        await retry.click();
        await expect(denied).toBeVisible();
        await expect(unconfirmed).toBeVisible();
        await expect(evidencePicker).toBeDisabled();
        await expect(page.getByText("Payment stopped", { exact: true })).toHaveCount(0);
        expect(attempts[2]).toMatchObject({ status: 409, response: { code: "REVIEW_SCOPE_CHANGED" } });
        expect(readOperation()).toEqual(committed);

        await selectWorkspace(fixture.organizationId);
        await retry.click();
        await expect(page.getByRole("link", { name: "Open receipt", exact: true })).toHaveAttribute("href", `/receipts/${receipt.receiptDocumentId}`);
        expect(attempts.map(({ status }) => status)).toEqual([409, 201, 409, 201]);
        const bytes = ({ key, body, actor }: typeof attempts[number]) => ({ key, body, actor });
        expect(attempts.map(bytes)).toEqual(Array.from({ length: 4 }, () => bytes(attempts[0])));
        expect(attempts[3]).toEqual(attempts[1]);
        expect(readOperation()).toEqual(committed);
        expect(fixture.readManualPayment(receipt.paymentId)).toEqual(posted);
      } finally {
        await page.unroute(intercepted);
        await switcher.close();
      }
      const body = JSON.parse(attempts[0].body);
      const allocation = { chargeId: former.chargeId, amountMinor: finalAmount };
      expect(body).toMatchObject({ organizationId: fixture.organizationId, tenancyId: former.tenancyId, source: "check",
        amountMinor: finalAmount, currencyCode: "USD", evidenceDocumentId: evidence.documentId, externalReference, allocations: [allocation] });
      expect(Date.parse(body.receivedAt)).toBeGreaterThan(Date.parse(formerEpisode.returned!));
      const dimensions = { book: fixture.accountingBookId, property: fixture.propertyId, unit: fixture.unitId,
        tenancy: former.tenancyId, receivable: former.receivableAccountId };
      expect(fixture.readManualPayment(receipt.paymentId)).toEqual({ accountingBookId: fixture.accountingBookId, tenancyId: former.tenancyId,
        receivableAccountId: former.receivableAccountId, actor: fixture.owner.id, amountMinor: finalAmount, source: "check",
        status: "succeeded", reconciliationStatus: "unreconciled", receiptDocumentId: receipt.receiptDocumentId,
        receiptTenancyId: former.tenancyId, evidenceDocumentId: evidence.documentId, evidenceUnitId: fixture.unitId,
        reference: externalReference, allocations: [allocation], entries: [
          { ...dimensions, account: "1010", debit: finalAmount, credit: 0 },
          { ...dimensions, account: "1100", debit: 0, credit: finalAmount },
        ] });
      return { ...receipt, externalReference, receivedAt: body.receivedAt as string,
        reviewedContextRecovery: { upstreamStatuses: attempts.map(({ status }) => status), deniedBeforePosting: true,
          committedOnce: true, returnedOriginalReceipt: true, exactKeyBodyAndActor: true } };
    });

    await test.step("recover the exact posted manual check by its external reference", async () => {
      await page.goto(`/app/payments?balanceTenancy=${last.tenancyId}#resident-balances`);
      const balances = page.locator("#resident-balances");
      const incoming = fixture.episodes.at(-1)!;
      await expect(balances.getByText(money(incoming.rent - incoming.paid), { exact: true })).toBeVisible();
      const reference = finalReceipt.externalReference.toLowerCase();
      await page.getByRole("searchbox", { name: "Payment or external reference" }).fill(reference);
      await page.getByRole("button", { name: "Find payment" }).click();
      await expect(page).toHaveURL((url) => url.searchParams.get("paymentReference") === reference
        && url.searchParams.get("balanceTenancy") === last.tenancyId);
      await expect(balances.getByText(money(incoming.rent - incoming.paid), { exact: true })).toBeVisible();
      await balances.getByRole("link", { name: "Back to resident balances", exact: true }).click();
      await expect(page).toHaveURL((url) => url.searchParams.get("paymentReference") === reference
        && !url.searchParams.has("balanceTenancy") && url.hash === "#resident-balances");
      await expect(page.getByRole("searchbox", { name: "Payment or external reference" })).toHaveValue(reference);
      await expect(page.getByText("Showing 1–1 of 1 payments", { exact: true })).toBeVisible();
      const register = page.getByRole("region", { name: "Recent payments" });
      const received = await register.locator("table time").getAttribute("datetime");
      expect(Date.parse(received ?? "")).toBe(Date.parse(finalReceipt.receivedAt));
      await register.getByRole("link", { name: `Open payment ${finalReceipt.publicReference}`, exact: true }).click();
      await expect(page.getByRole("heading", { name: finalReceipt.publicReference, exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "View historical receipt" })).toHaveAttribute("href", `/receipts/${finalReceipt.receiptDocumentId}`);
    });

    await test.step("show the settled former balance and exact receipt only to the correct household", async () => {
      const formerResident = residentContexts[0].pages()[0];
      const incomingResident = residentContexts.at(-1)!.pages()[0];
      const receiptPath = `/receipts/${finalReceipt.receiptDocumentId}`;
      await formerResident.goto("/home");
      const history = formerResident.getByRole("region", { name: "Past tenancy balances" });
      await expect(history.getByRole("listitem")).toHaveCount(1);
      await expect(history.getByText("$0.00", { exact: true })).toBeVisible();
      const formerPayments = formerResident.getByRole("region", { name: "Recent payments" });
      await expect(formerPayments.getByRole("link", { name: "Receipt", exact: true })).toHaveCount(2);
      await formerPayments.locator(`a[href="${receiptPath}?from=resident-home"]`).click();
      await expect(formerResident.getByRole("heading", { name: "Payment receipt", exact: true })).toBeVisible();
      await expect(formerResident.getByText(formerEpisode.person.household, { exact: true })).toBeVisible();
      await expect(formerResident.getByText(finalReceipt.externalReference, { exact: true })).toBeVisible();
      await expect(formerResident.getByText(money(finalAmount), { exact: true }).first()).toBeVisible();

      await incomingResident.goto("/home");
      await expect(incomingResident.getByRole("region", { name: "Past tenancy balances" })).toHaveCount(0);
      const incomingEpisode = fixture.episodes.at(-1)!;
      const incomingBalance = incomingResident.getByText("Current balance", { exact: true }).locator("..");
      await expect(incomingBalance.getByText(money(incomingEpisode.rent - incomingEpisode.paid), { exact: true })).toBeVisible();
      const incomingPayments = incomingResident.getByRole("region", { name: "Recent payments" });
      await expect(incomingPayments.getByRole("link", { name: "Receipt", exact: true })).toHaveCount(1);
      await expect(incomingPayments.getByRole("link", { name: "Receipt", exact: true })).toHaveAttribute("href", `/receipts/${last.receiptDocumentId}?from=resident-home`);
      await incomingResident.goto(receiptPath);
      await expect(incomingResident.getByText("Receipt unavailable", { exact: true })).toBeVisible();
      await expect(incomingResident.getByText(finalReceipt.externalReference, { exact: true })).toHaveCount(0);
    });

    await test.step("recover both audited external reference changes on the same former receipt", async () => {
      const detailPath = `/app/payments/${finalReceipt.paymentId}`;
      const receiptPath = `/receipts/${finalReceipt.receiptDocumentId}`;
      const correctionPath = `/api/v1/payments/${finalReceipt.paymentId}/corrections`;
      const correctedReference = "SYNTHETIC-CORRECTED-FINAL-CHECK";
      const originalPosting = fixture.readManualPayment(finalReceipt.paymentId);
      const timeline = page.getByRole("region", { name: "Correction timeline" });

      for (const [reference, reason, version] of [
        [correctedReference, "Correct the check number on the synthetic bank statement", 2],
        ["", "Clear the synthetic reference after the check evidence review", 3],
      ] as const) {
        await page.goto(detailPath);
        await page.getByLabel("Correction type").selectOption("metadata_correction");
        await page.getByLabel("Why is this correction required?").fill(reason);
        await page.getByLabel("Corrected external reference").fill(reference);
        await page.getByRole("button", { name: "Review correction", exact: true }).click();
        await expect(page.getByText("Final confirmation", { exact: true })).toBeVisible();
        const captured = capturePost(page, correctionPath);
        await page.getByRole("button", { name: "Confirm and post correction", exact: true }).click();
        const response = await captured;
        expect(response.status(), await response.text()).toBe(200);
        expect(await response.json()).toMatchObject({ paymentId: finalReceipt.paymentId, version,
          correctionType: "metadata_correction", paymentStatus: "succeeded", correctiveJournalTransactionId: null });
        await expect(page.getByText("Correction posted", { exact: true })).toBeVisible();
      }

      await page.goto(detailPath);
      const rows = timeline.getByRole("listitem");
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0).locator("dd")).toHaveText([finalReceipt.externalReference, correctedReference]);
      await expect(rows.nth(1).locator("dd")).toHaveText([correctedReference, "Cleared"]);
      await expect(page.getByRole("link", { name: "View historical receipt" })).toHaveAttribute("href", receiptPath);
      expect(fixture.readManualPayment(finalReceipt.paymentId)).toEqual({ ...originalPosting, reference: null });

      const formerResident = residentContexts[0].pages()[0];
      await formerResident.goto(receiptPath);
      await expect(formerResident.getByRole("heading", { name: "Payment receipt", exact: true })).toBeVisible();
      await expect(formerResident.getByText(money(finalAmount), { exact: true }).first()).toBeVisible();
      await expect(formerResident.getByText("Not provided", { exact: true })).toBeVisible();
      await expect(formerResident.getByText(correctedReference, { exact: true })).toHaveCount(0);

      const auditor = await fixture.inviteReadOnlyAuditor();
      const auditorContext = await browser.newContext({ baseURL });
      try {
        const auditorPage = await auditorContext.newPage();
        await signIn(auditorPage, auditor.email, auditor.password, detailPath);
        const auditorTimeline = auditorPage.getByRole("region", { name: "Correction timeline" });
        await expect(auditorTimeline.getByRole("listitem")).toHaveCount(2);
        await expect(auditorTimeline.getByText("Prior external reference", { exact: true })).toHaveCount(0);
        await expect(auditorTimeline.getByText(finalReceipt.externalReference, { exact: true })).toHaveCount(0);
        await expect(auditorTimeline.getByText(correctedReference, { exact: true })).toHaveCount(0);
      } finally {
        await auditorContext.close();
      }
    });

    const trace = fixture.trace();
    expect(deniedActivation).toEqual([409, 409]);
    expect(deniedListing).toEqual([422]);
    expect(recoveredCommittedHandover).not.toBeNull();
    expect(recoveredCommittedHandback).not.toBeNull();
    expect(listingStates).toEqual([200, 404, 404, 200, 404, 404, 200, 404]);
    expect(trace).toEqual({ episodes: results.map((record, index) => ({ tenancy: record.tenancyId, lease: record.leaseId,
      household: record.householdId, receivable: record.receivableAccountId, schedule: record.chargeScheduleId,
      signedVersion: fixture.episodes[index].pdf.versionId, start: fixture.episodes[index].start, end: null,
      returned: fixture.episodes[index].returned, status: fixture.episodes[index].returned ? "closed" : "active",
      scheduleState: fixture.episodes[index].returned ? "ended" : "active" })), overlaps: 0, handovers: 3, handbacks: 2, unbalanced: 0 });
    for (const key of ["tenancyId", "leaseId", "householdId", "receivableAccountId", "chargeScheduleId", "signedDocumentVersionId"] as const) {
      expect(new Set(results.map((record) => record[key])).size).toBe(3);
    }
    const output = testInfo.outputPath("repeat-tenancy-evidence.json");
    await writeFile(output, JSON.stringify({ postgres: fixture.postgres, distinctEpisodes: results.length,
      handovers: trace.handovers, handbacks: trace.handbacks, overlappingEpisodes: trace.overlaps, unbalancedJournals: trace.unbalanced,
      availabilityHTTP: listingStates, deniedOccupancyPublication: deniedListing, inclusiveHandbackDenials: deniedActivation,
      recoveredCommittedActivation: { exactBodyAndKey: true, tenancies: 1, leases: 1, schedules: 1, leaseAudits: 1 },
      recoveredCommittedHandover,
      recoveredCommittedHandback,
      republishedFutureDates: fixture.futureDates, formerResidentReceipts: 2,
      formerResidentBalancesMinor: fixture.episodes.filter(({ returned }) => returned).map(({ rent, paid }) => rent - paid),
      exactResidentDownloads: 3,
      successorReceiptDenials: 2, successorDocumentDenials: 2,
      operatorFormerBalanceAndCrossFilterStateVerified: true,
      formerResidentFinalExternalCheck: { amountMinor: finalAmount, remainingMinor: 0,
        exactReplay: true, gatewayInterruptedExactReplay: true, successorReceiptDenied: true, balancedJournal: true, operatorReferenceRecovery: true,
        reviewedContextRecovery: finalReceipt.reviewedContextRecovery,
        auditedReferenceChanges: 2, explicitClear: true, readOnlyAuditorExcluded: true, correctionJournalChange: false } }, null, 2) + "\n");
    await testInfo.attach("repeat tenancy readback", { path: output, contentType: "application/json" });
  } finally {
    await Promise.all([visitorContext.close(), ...residentContexts.map((context) => context.close())]);
  }
});
