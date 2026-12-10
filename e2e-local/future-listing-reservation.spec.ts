import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { prepareFutureListingReservation, type FutureListingEpisode } from "./future-listing-reservation-fixture";
import { signIn } from "./maintenance-fixture";

const recordPath = "/app/leases/record";
const activationPath = "/api/v1/tenancies/activate-existing-lease";
const listingPath = "/api/v1/rental-listings";
const statusPath = `${listingPath}/status`;
const capturePost = (page: Page, path: string) => page.waitForResponse(
  (response) => new URL(response.url()).pathname === path && response.request().method() === "POST",
);
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

interface Recording {
  tenancyId: string;
  householdId: string;
  leaseId: string;
  receivableAccountId: string;
  chargeScheduleId: string;
  signedDocumentVersionId: string;
  possessionStatus: "active" | "scheduled";
}

async function recordEpisode(page: Page, fixture: Awaited<ReturnType<typeof prepareFutureListingReservation>>,
  episode: FutureListingEpisode, status: Recording["possessionStatus"]) {
  await page.goto(recordPath);
  await page.getByLabel("Property", { exact: true }).selectOption(fixture.propertyId);
  await page.getByLabel("Unit", { exact: true }).selectOption(fixture.unitId);
  await page.locator("#household-name").fill(episode.household);
  await page.getByLabel("First name", { exact: true }).fill(episode.name);
  await page.getByLabel("Last name", { exact: true }).fill("Fixture");
  await page.getByLabel("Email", { exact: true }).fill(episode.email);
  await page.getByLabel("Start date", { exact: true }).fill(episode.start);
  await page.getByLabel("End date", { exact: true }).fill(episode.end);
  await page.getByLabel("First recurring charge date").fill(episode.start);
  await page.locator("#rent-amount").fill("1200.00");
  await page.locator("#signed-document").selectOption(episode.pdf.versionId);
  const filePath = `/api/v1/documents/${episode.pdf.documentId}/download?versionId=${episode.pdf.versionId}`;
  await expect(page.getByRole("link", { name: "Download selected PDF" })).toHaveAttribute("href", filePath);
  const downloaded = await page.request.get(filePath);
  expect(downloaded.status()).toBe(200);
  expect(digest(await downloaded.body())).toBe(episode.pdf.digest);
  await page.getByRole("button", { name: "Review tenancy", exact: true }).click();
  await expect(page.getByText("Final review", { exact: true })).toBeVisible();
  await expect(page.getByText(`${episode.start} → ${episode.end}`, { exact: true })).toBeVisible();
  const captured = capturePost(page, activationPath);
  await page.getByRole("button", { name: "Confirm and activate tenancy", exact: true }).click();
  const response = await captured;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({ organizationId: fixture.organizationId,
    lease: { startDate: episode.start, endDate: episode.end, signedDocumentId: episode.pdf.documentId,
      signedDocumentVersionId: episode.pdf.versionId }, firstChargeDueDate: episode.start });
  const recorded = await response.json() as Recording;
  expect(recorded).toMatchObject({ possessionStatus: status, signedDocumentVersionId: episode.pdf.versionId });
  await expect(page.getByText(status === "active" ? "Tenancy activated" : "Tenancy scheduled", { exact: true })).toBeVisible();
  return recorded;
}

test("recording a different future tenancy pauses a conflicting link and the owner republishes for the day after its term", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareFutureListingReservation();
  const { dates, listing } = fixture;
  const share = `/l/${listing.publicId}`;
  const context = await browser.newContext({ baseURL });
  const visitor = await context.newPage();
  const observations: { status: number; mediaStatus: number; day: string | null }[] = [];

  async function expectShare(status: 200 | 404, expectedDay?: string) {
    const navigation = await visitor.goto(share);
    const photo = await visitor.request.get(`${share}/media/0`);
    expect(navigation?.status()).toBe(status);
    expect(photo.status()).toBe(status);
    const title = visitor.getByRole("heading", { name: listing.title, exact: true });
    if (status === 200) {
      await expect(title).toBeVisible();
      await expect(visitor.locator("time[datetime]")).toHaveAttribute("datetime", expectedDay!);
      expect(digest(await photo.body())).toBe(fixture.photo.digest);
      for (const episode of [fixture.current, fixture.successor]) {
        await expect(visitor.getByText(episode.household, { exact: true })).toHaveCount(0);
      }
    } else {
      await expect(title).toHaveCount(0);
      await expect(visitor.locator("time[datetime]")).toHaveCount(0);
    }
    observations.push({ status, mediaStatus: photo.status(), day: expectedDay ?? null });
  }

  try {
    await signIn(page, fixture.owner.email, fixture.owner.password, recordPath);
    const current = await test.step("check that the future advertisement remains visible during the current household's handover", async () => {
      const active = await recordEpisode(page, fixture, fixture.current, "active");
      await page.getByRole("link", { name: "Tenancy closeout" }).click();
      await page.getByRole("link", { name: "Move-in handover" }).click();
      await page.getByLabel("Actual handover date").fill(dates.today);
      await page.getByLabel("Keys or access devices transferred").fill("2");
      await page.getByLabel("Condition checklist reference or brief summary").fill("Synthetic current household handover");
      await page.getByRole("checkbox", { name: "I reviewed the lease and rent schedule. This move-in record keeps the existing dates." }).check();
      await page.getByRole("button", { name: "Confirm keys and condition" }).click();
      await expect(page.getByText("Handover confirmed", { exact: true })).toBeVisible();
      await expect(page.getByText(`Actual handover ${dates.today}`, { exact: true })).toBeVisible();
      await expectShare(200, dates.futureEnd);
      return active;
    });
    const published = fixture.readListing();
    expect(published).toMatchObject({ status: "published", publicId: listing.publicId, availableOn: dates.futureEnd,
      photoVersion: fixture.photo.versionId, reservationPauses: [] });
    const currentBefore = fixture.readTenancies();
    expect(currentBefore).toHaveLength(1);

    const successor = await test.step("record the distinct exact future PDF and observe the conflicting listing pause", async () => {
      const scheduled = await recordEpisode(page, fixture, fixture.successor, "scheduled");
      await expectShare(404);
      return scheduled;
    });
    expect(successor.householdId).not.toBe(current.householdId);
    expect(successor.leaseId).not.toBe(current.leaseId);
    expect(successor.chargeScheduleId).not.toBe(current.chargeScheduleId);
    expect(successor.receivableAccountId).not.toBe(current.receivableAccountId);
    expect(successor.signedDocumentVersionId).not.toBe(current.signedDocumentVersionId);
    const episodes = fixture.readTenancies();
    expect(episodes).toHaveLength(2);
    expect(episodes[0]).toEqual(currentBefore[0]);
    const exactEpisodes = [[current, fixture.current], [successor, fixture.successor]] as const;
    for (const [index, [recorded, episode]] of exactEpisodes.entries()) {
      expect(episodes[index]).toMatchObject({ tenancyId: recorded.tenancyId, status: recorded.possessionStatus,
        household: recorded.householdId, receivable: recorded.receivableAccountId, lease: recorded.leaseId,
        termStart: episode.start, termEnd: episode.end, possessionStart: episode.start, possessionEnd: episode.end,
        version: episode.pdf.versionId, schedule: recorded.chargeScheduleId, scheduleStart: episode.start,
        handedOverOn: index === 0 ? dates.today : null, returnedOn: null });
    }
    const paused = fixture.readListing();
    expect(paused).toEqual({ ...published, status: "paused", version: published.version + 1,
      reservationPauses: [{ tenancyId: successor.tenancyId, version: published.version + 1 }] });

    await test.step("refuse republication on the successor's inclusive final date", async () => {
      await page.goto(`/app/rentals/${fixture.unitId}/listing`);
      await expect(page.getByText("paused", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Available on")).toHaveValue(dates.futureEnd);
      const captured = capturePost(page, statusPath);
      await page.getByRole("button", { name: "Publish share link" }).click();
      const refusal = await captured;
      expect(refusal.status()).toBe(422);
      expect(refusal.request().postDataJSON()).toMatchObject({ listingId: listing.listingId, expectedVersion: paused.version,
        status: "published" });
      const error = "The advertised date overlaps a tenancy. Choose an available date before publishing.";
      expect(await refusal.json()).toMatchObject({ error });
      await expect(page.getByText(error, { exact: true })).toBeVisible();
      expect(fixture.readListing()).toEqual(paused);
      expect(fixture.readTenancies()).toEqual(episodes);
      await expectShare(404);
    });

    await test.step("republish the same link for the day after the future reservation", async () => {
      const availability = page.getByLabel("Available on");
      await availability.fill(dates.afterFuture);
      const publish = page.getByRole("button", { name: "Publish share link" });
      await expect(publish).toBeDisabled();
      const saving = capturePost(page, listingPath);
      await page.getByRole("button", { name: "Save draft" }).click();
      const saved = await saving;
      expect(saved.status(), await saved.text()).toBe(200);
      expect(saved.request().postDataJSON()).toMatchObject({ unitId: fixture.unitId, expectedVersion: paused.version,
        details: { availableOn: dates.afterFuture, photos: [{ documentVersionId: fixture.photo.versionId }] } });
      expect(await saved.json()).toMatchObject({ listingId: listing.listingId, publicId: listing.publicId,
        status: "draft", version: paused.version + 1 });
      await expect(page.getByText(/^Listing draft saved/)).toBeVisible();
      await expectShare(404);
      const publishing = capturePost(page, statusPath);
      await publish.click();
      const restored = await publishing;
      expect(restored.status(), await restored.text()).toBe(200);
      expect(await restored.json()).toMatchObject({ listingId: listing.listingId, publicId: listing.publicId,
        status: "published", version: paused.version + 2 });
      await expect(page.getByText(/^Listing published as unlisted/)).toBeVisible();
      await expectShare(200, dates.afterFuture);
      expect(fixture.readListing()).toEqual({ ...paused, status: "published", availableOn: dates.afterFuture,
        version: paused.version + 2 });
      expect(fixture.readTenancies()).toEqual(episodes);
    });

    await writeFile(testInfo.outputPath("future-listing-reservation-evidence.json"), JSON.stringify({
      postgres: fixture.postgres, dates, observations, listing: fixture.readListing(), tenancies: episodes, deniedPublication: 422,
    }, null, 2), { mode: 0o600 });
  } finally {
    await context.close();
  }
});
