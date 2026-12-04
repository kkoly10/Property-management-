import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./maintenance-fixture";
import { prepareRepeatTenancy, type RecordedEpisode } from "./repeat-tenancy-fixture";

const newLease = "/app/leases/record";
const activationPath = "/api/v1/tenancies/activate-existing-lease";
const closeout = (tenancyId: string) => `/app/tenancies/${tenancyId}/closeout`;
const money = (minor: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(minor / 100);
const capturePost = (page: Page, path: string) => page.waitForResponse(
  (response) => new URL(response.url()).pathname === path && response.request().method() === "POST",
);
const deliveryPath = (id: string, version: string) => `/api/v1/document-deliveries/${id}/download?version=${version}`;
type ConnectedEpisode = RecordedEpisode & { deliveryId: string; receiptDocumentId: string };

async function verifyExactFile(page: Page, path: string, digest: string) {
  const downloaded = await page.request.get(path);
  expect(downloaded.ok()).toBe(true);
  expect(createHash("sha256").update(await downloaded.body()).digest("hex")).toBe(digest);
}

async function submitActivation(page: Page, start: string) {
  await page.getByLabel("Start date", { exact: true }).fill(start);
  await page.getByLabel("First recurring charge date").fill(start);
  await page.getByRole("button", { name: "Review tenancy", exact: true }).click();
  await expect(page.getByText("Final review", { exact: true })).toBeVisible();
  const captured = capturePost(page, activationPath);
  await page.getByRole("button", { name: "Confirm and activate tenancy", exact: true }).click();
  return captured;
}

async function recordHandover(page: Page, tenancyId: string, start: string, index: number) {
  await page.getByRole("link", { name: "Move-in handover" }).click();
  await expect(page).toHaveURL(`/app/tenancies/${tenancyId}/move-in`);
  await expect(page.getByText("No handover recorded", { exact: true })).toBeVisible();
  await page.getByLabel("Actual handover date").fill(start);
  await page.getByLabel("Keys or access devices transferred").fill("2");
  await page.getByLabel("Condition checklist reference or brief summary").fill(`Fixture condition record ${index + 1}`);
  await page.getByRole("checkbox", { name: "I reviewed the lease and rent schedule. This move-in record keeps the existing dates." }).check();
  await page.getByRole("button", { name: "Confirm keys and condition" }).click();
  await expect(page.getByText("Handover confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText(`Actual handover ${start}`, { exact: true })).toBeVisible();
  await expect(page.getByText("Keys or access devices transferred 2", { exact: true })).toBeVisible();
}

async function recordHandback(page: Page, tenancyId: string, date: string) {
  await page.getByRole("link", { name: "Back to tenancy" }).click();
  await expect(page).toHaveURL(closeout(tenancyId));
  await page.getByLabel("Actual handback date").fill(date);
  await page.getByRole("checkbox", { name: "I confirm the household has returned possession on the date above." }).check();
  const captured = capturePost(page, `/api/v1/tenancies/${tenancyId}/closeout`);
  await page.getByRole("button", { name: "Record handback" }).click();
  const response = await captured;
  expect(response.status(), await response.text()).toBe(200);
  expect(await response.json()).toMatchObject({ tenancyId, state: "returned", returnedOn: date });
  await expect(page.getByText("Possession returned", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Record handback" })).toHaveCount(0);
}

test("three households use one unit in order while former residents retain their own signed evidence and receipts", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareRepeatTenancy();
  const visitorContext = await browser.newContext({ baseURL });
  const visitor = await visitorContext.newPage();
  const residentContexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  const listing = `/l/${fixture.publicId}`;
  const listingEditor = `/app/rentals/${fixture.unitId}/listing`;
  const listingStates: number[] = [];
  const deniedActivation: number[] = [];
  const deniedListing: number[] = [];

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
        const activation = await submitActivation(page, episode.start);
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
        await recordHandover(page, recorded.tenancyId, episode.start, index);
        return recorded;
      });

      const scoped = fixture.connectAndCharge(active, episode.person, episode.start);
      const payment = await fixture.recordPayment(active.tenancyId, scoped.chargeId, episode.paid);
      results.push({ ...active, deliveryId: scoped.deliveryId, receiptDocumentId: payment.receiptDocumentId });

      if (episode.returned) {
        const returnedOn = episode.returned;
        await test.step(`record actual handback ${index + 1} and republish the same listing for a future date`, async () => {
          await recordHandback(page, active.tenancyId, returnedOn);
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
        await expect(receipt).toHaveAttribute("href", `/receipts/${record.receiptDocumentId}`);
        await receipt.click();
        await expect(resident.getByRole("heading", { name: "Payment receipt", exact: true })).toBeVisible();
        await expect(resident.getByText(episode.person.household, { exact: true })).toBeVisible();
        await expect(resident.getByText(money(episode.paid), { exact: true }).first()).toBeVisible();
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

    const trace = fixture.trace();
    expect(deniedActivation).toEqual([409, 409]);
    expect(deniedListing).toEqual([422]);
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
      republishedFutureDates: fixture.futureDates, formerResidentReceipts: 2,
      formerResidentBalancesMinor: fixture.episodes.filter(({ returned }) => returned).map(({ rent, paid }) => rent - paid),
      exactResidentDownloads: 3,
      successorReceiptDenials: 2, successorDocumentDenials: 2 }, null, 2) + "\n");
    await testInfo.attach("repeat tenancy readback", { path: output, contentType: "application/json" });
  } finally {
    await Promise.all([visitorContext.close(), ...residentContexts.map((context) => context.close())]);
  }
});
