import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type APIResponse, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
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
type Fixture = Awaited<ReturnType<typeof prepareFutureListingReservation>>;

interface PublicationReceipt {
  listingId: string;
  publicId: string;
  status: "published";
  visibility: "unlisted";
  version: number;
}

function readPublicationEvidence(fixture: Fixture, version: number, operationKey?: string) {
  const database = new URL(process.env.CRECY_FUTURE_LISTING_E2E_DB_URL ?? "postgresql://invalid.local/test");
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || !database.port
    || database.pathname !== "/postgres" || database.search || database.hash || api.hostname !== "127.0.0.1"
    || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Publication evidence requires the disposable loopback database.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const organization = quote(fixture.organizationId);
  const listing = quote(fixture.listing.listingId);
  const actor = quote(fixture.owner.id);
  const publishedVersion = quote(String(version));
  const key = operationKey ? quote(operationKey) : "null";
  const query = `with receipts as (select idempotency_key,response_body from private.idempotency_records
    where organization_id=${organization} and actor_user_id=${actor} and route='SetRentalListingStatus'
      and resource_type='rental_listing' and resource_id=${listing} and state='completed' and response_status=200
      and response_body->>'status'='published' and response_body->>'version'=${publishedVersion})
    select jsonb_build_object(
      'audits',(select count(*) from audit.audit_events where organization_id=${organization} and actor_user_id=${actor}
        and action_code='rental_listing.status_changed' and resource_id=${listing}
        and after_data->>'status'='published' and after_data->>'version'=${publishedVersion}),
      'receipts',(select count(*) from receipts),
      'operationReceipts',(select count(*) from receipts where idempotency_key=${key}),
      'historicalReceipt',(select response_body from receipts where idempotency_key=${key}));`;
  try {
    return JSON.parse(execFileSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
      env, encoding: "utf8", input: query, timeout: 15_000, stdio: ["pipe", "pipe", "pipe"],
    })) as { audits: number; receipts: number; operationReceipts: number; historicalReceipt: PublicationReceipt | null };
  } catch {
    throw new Error("Could not read the synthetic listing publication evidence.");
  }
}

interface Recording {
  tenancyId: string;
  householdId: string;
  leaseId: string;
  receivableAccountId: string;
  chargeScheduleId: string;
  signedDocumentVersionId: string;
  possessionStatus: "active" | "scheduled";
}

async function recordEpisode(page: Page, fixture: Fixture,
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
  const editorPath = `/app/rentals/${fixture.unitId}/listing`;
  const context = await browser.newContext({ baseURL });
  const visitor = await context.newPage();
  const observations: { status: number; mediaStatus: number; day: string | null }[] = [];

  async function expectShare(status: 200 | 404, expectedDay?: string, includeInObservations = true) {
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
    if (includeInObservations) observations.push({ status, mediaStatus: photo.status(), day: expectedDay ?? null });
    return { status: navigation?.status(), mediaStatus: photo.status() };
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
    const seededPublish = fixture.readListing();
    expect(seededPublish).toMatchObject({ status: "published", publicId: listing.publicId, availableOn: dates.futureEnd,
      photoVersion: fixture.photo.versionId, reservationPauses: [] });
    const currentBefore = fixture.readTenancies();
    expect(currentBefore).toHaveLength(1);

    const lostPublish = await test.step("publish from the phone editor while its committed reply is lost", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(editorPath);
      const pausing = capturePost(page, statusPath);
      await page.getByRole("button", { name: "Pause", exact: true }).press("Enter");
      expect((await pausing).status()).toBe(200);
      await expect(page.getByText("paused", { exact: true })).toBeVisible();
      const beforePublish = fixture.readListing();
      expect(beforePublish).toEqual({ ...seededPublish, status: "paused", version: seededPublish.version + 1 });
      const expectedVersion = beforePublish.version + 1;
      expect(readPublicationEvidence(fixture, expectedVersion)).toEqual({ audits: 0, receipts: 0, operationReceipts: 0, historicalReceipt: null });

      const isStatus = (url: URL) => url.pathname === statusPath;
      let forwarded: APIResponse | undefined;
      await page.route(isStatus, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        forwarded = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        await route.abort("connectionreset");
      });
      const failedReply = page.waitForEvent("requestfailed", (request) => request.method() === "POST" && isStatus(new URL(request.url())));
      const publish = page.getByRole("button", { name: "Publish share link", exact: true });
      await publish.press("Enter");
      const request = await failedReply;
      await page.unroute(isStatus);
      if (!forwarded) throw new Error("The lost-response publish did not reach the disposable server.");
      const operationKey = request.headers()["idempotency-key"];
      const body = request.postData();
      if (!operationKey || !body) throw new Error("The browser publication did not send its exact request and operation key.");
      expect(request.headers()["x-crecy-expected-actor"]).toBe(fixture.owner.id);
      expect(request.postDataJSON()).toEqual({ organizationId: fixture.organizationId, listingId: listing.listingId,
        expectedVersion: beforePublish.version, status: "published" });
      expect(forwarded.status()).toBe(200);
      expect(forwarded.headers()["x-crecy-listing-publication-receipt"] === operationKey).toBe(true);
      const receipt = await forwarded.json() as PublicationReceipt;
      expect(receipt).toEqual({ listingId: listing.listingId, publicId: listing.publicId,
        status: "published", visibility: "unlisted", version: expectedVersion });
      const unconfirmed = page.getByRole("alert").filter({ hasText: "Listing update unconfirmed" });
      await expect(unconfirmed.getByRole("button", { name: "Retry same publication", exact: true })).toBeEnabled();
      await expect(page.getByText(/^Listing published as unlisted/)).toHaveCount(0);
      await expect(page.getByLabel("Shareable listing URL", { exact: true })).toHaveCount(0);
      expect(readPublicationEvidence(fixture, receipt.version, operationKey)).toEqual({
        audits: 1, receipts: 1, operationReceipts: 1, historicalReceipt: receipt,
      });
      expect(fixture.readListing()).toEqual({ ...beforePublish, status: "published", version: receipt.version });
      return { operationKey, body, receipt };
    });
    const published = fixture.readListing();

    const successor = await test.step("record the distinct exact future PDF and observe the conflicting listing pause", async () => {
      const reservationTab = await page.context().newPage();
      try {
        const scheduled = await recordEpisode(reservationTab, fixture, fixture.successor, "scheduled");
        await expectShare(404);
        return scheduled;
      } finally {
        await reservationTab.close();
      }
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

    const recovered = await test.step("replay the original publish receipt and reopen the now-paused exact listing", async () => {
      const replayed = capturePost(page, statusPath);
      const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === statusPath && response.request().method() === "GET");
      await page.getByRole("button", { name: "Retry same publication", exact: true }).press("Enter");
      const replay = await replayed;
      expect(replay.status()).toBe(200);
      expect(replay.request().postData() === lostPublish.body).toBe(true);
      expect(replay.request().headers()["idempotency-key"] === lostPublish.operationKey).toBe(true);
      expect(replay.request().headers()["x-crecy-expected-actor"]).toBe(fixture.owner.id);
      expect(replay.headers()["x-crecy-listing-publication-receipt"] === lostPublish.operationKey).toBe(true);
      expect(await replay.json()).toEqual(lostPublish.receipt);
      const current = await refreshed;
      expect(current.status()).toBe(200);
      expect(current.request().headers()["x-crecy-expected-actor"]).toBe(fixture.owner.id);
      expect(Object.fromEntries(new URL(current.url()).searchParams)).toEqual({ organizationId: fixture.organizationId,
        unitId: fixture.unitId, listingId: listing.listingId });
      expect(await current.json()).toEqual({ listingId: listing.listingId, publicId: listing.publicId,
        status: "paused", visibility: "unlisted", version: paused.version, availableOn: dates.futureEnd });
      await expect(page.getByText("Publication recorded. This listing has changed since then.", { exact: true })).toBeVisible();
      await expect(page.getByText("Current listing status: paused.", { exact: true })).toBeVisible();
      await expect(page.getByText(/^Listing published as unlisted/)).toHaveCount(0);
      await expect(page.getByLabel("Shareable listing URL", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Copy", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Retry same publication", exact: true })).toHaveCount(0);
      const publicAccess = await expectShare(404, undefined, false);
      const evidence = readPublicationEvidence(fixture, lostPublish.receipt.version, lostPublish.operationKey);
      expect(evidence).toEqual({ audits: 1, receipts: 1, operationReceipts: 1, historicalReceipt: lostPublish.receipt });
      expect(fixture.readListing()).toEqual(paused);
      expect(fixture.readTenancies()).toEqual(episodes);

      const reload = page.getByRole("link", { name: "Reload this listing", exact: true });
      await expect(reload).toHaveAttribute("href", editorPath);
      const navigation = page.waitForRequest((request) => request.isNavigationRequest() && request.method() === "GET"
        && new URL(request.url()).pathname === editorPath);
      await reload.press("Enter");
      await navigation;
      await expect(page).toHaveURL(`${baseURL}${editorPath}`);
      await expect(page.getByText("paused", { exact: true })).toBeVisible();
      await expect(page.getByText("Publication recorded. This listing has changed since then.", { exact: true })).toHaveCount(0);
      return { evidence, publicAccess };
    });

    await test.step("refuse republication on the successor's inclusive final date", async () => {
      await page.goto(editorPath);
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
    expect(readPublicationEvidence(fixture, lostPublish.receipt.version, lostPublish.operationKey)).toEqual(recovered.evidence);
    await testInfo.attach("listing-publication-after-reservation-replay", { contentType: "application/json", body: JSON.stringify({
      organizationId: fixture.organizationId, unitId: fixture.unitId, listingId: listing.listingId,
      publishedVersion: lostPublish.receipt.version, pausedVersion: paused.version, automaticPauseTenancyId: successor.tenancyId,
      sameBody: true, sameOperationKey: true, exactHistoricalReceiptPreserved: true, currentPausedReadVerified: true,
      publicationAudits: recovered.evidence.audits, publicationReceipts: recovered.evidence.receipts,
      automaticPauses: paused.reservationPauses.length, shareAndSuccessWithheld: true,
      anonymousStatus: recovered.publicAccess.status, anonymousMediaStatus: recovered.publicAccess.mediaStatus,
      reloadHref: editorPath, nextDayRepublishedSameLink: true,
    }) });
  } finally {
    await context.close();
  }
});
