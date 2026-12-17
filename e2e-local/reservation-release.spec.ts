import { createHash, createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { strFromU8, unzipSync } from "fflate";
import { signIn } from "./maintenance-fixture";
import { prepareReservationRelease, type ScheduledReservation } from "./reservation-release-fixture";

const activationPath = "/api/v1/tenancies/activate-existing-lease";
const recordLease = "/app/leases/record";
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const capturePost = (page: Page, path: string) => page.waitForResponse(
  (response) => new URL(response.url()).pathname === path && response.request().method() === "POST",
);

async function readMoveInSubmission(request: Request) {
  const action = request.headers()["next-action"];
  const contentType = request.headers()["content-type"];
  const body = request.postDataBuffer();
  if (!action || !contentType?.startsWith("multipart/form-data;") || !body) throw new Error("The move-in action lacked form data.");
  const form = await new Response(new Uint8Array(body), { headers: { "content-type": contentType } }).formData();
  const fields = Array.from(form.entries(), ([name, value]) => {
    if (typeof value !== "string") throw new Error("The move-in action unexpectedly contained a file.");
    return [name, value];
  });
  return { action, fields };
}

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(normalized)) throw new Error("Invalid synthetic authenticator enrollment secret.");
  const bits = [...normalized].map((letter) => alphabet.indexOf(letter).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  return String((hmac.readUInt32BE(hmac[hmac.length - 1] & 15) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

async function enterMfa(page: Page, next: string) {
  await page.getByRole("link", { name: "Verify with MFA", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === next);
  await page.getByRole("button", { name: "Set up authenticator" }).click();
  await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
  const secret = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
  if (!secret) throw new Error("Synthetic authenticator enrollment secret is unavailable.");
  const remaining = 30_000 - Date.now() % 30_000;
  if (remaining < 1_500) await sleep(remaining + 150);
  await page.getByLabel("Six-digit code").fill(authenticatorCode(secret));
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(next);
}

test("an owner releases an unfunded no-show with MFA and retains the signed package", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareReservationRelease();
  const contexts = await Promise.all([browser.newContext({ baseURL }), browser.newContext({ baseURL })]);
  const [visitor, participant] = await Promise.all(contexts.map((context) => context.newPage()));
  const publicPath = `/l/${fixture.listing.publicId}`;
  const agreementPath = `/documents/agreements/${fixture.agreement}`;
  const bundlePath = `/api/v1/rental-agreements/${fixture.agreement}/artifacts?surface=participant&kind=bundle`;
  const evidence = "Synthetic authorization record for the reservation no-show";
  const listingStatuses: number[] = [];

  async function publicListing(status: number, availableOn?: string) {
    const response = await visitor.goto(publicPath);
    expect(response?.status()).toBe(status);
    listingStatuses.push(status);
    const heading = visitor.getByRole("heading", { name: fixture.listing.title, exact: true });
    if (status === 200) {
      await expect(heading).toBeVisible();
      if (availableOn) await expect(visitor.locator(`time[datetime="${availableOn}"]`)).toBeVisible();
    } else {
      await expect(heading).toHaveCount(0);
    }
  }

  async function signedPackage() {
    const bundle = await participant.request.get(bundlePath);
    expect(bundle.status(), bundle.status() === 200 ? undefined : await bundle.text()).toBe(200);
    const entries = unzipSync(await bundle.body());
    const signedPdf = digest(entries["rental-agreement.pdf"]);
    const signatureRecord = digest(entries["signature-record.json"]);
    expect(signedPdf).toBe(fixture.pdf.digest);
    const record = JSON.parse(strFromU8(entries["signature-record.json"]));
    expect(record).toMatchObject({ sourceVersionId: fixture.pdf.versionId, sourceSha256: signedPdf, signatures: expect.any(Array) });
    expect(record.signatures).toHaveLength(2);
    expect(strFromU8(entries["SHA256SUMS.txt"])).toBe(`${signedPdf}  rental-agreement.pdf\n${signatureRecord}  signature-record.json\n`);
    return { signedPdf, signatureRecord };
  }

  try {
    const recorded = await test.step("record the exact signed lease as a future reservation", async () => {
      await publicListing(200, fixture.start);
      await signIn(page, fixture.owner.email, fixture.owner.password, recordLease);
      await page.getByLabel("Property", { exact: true }).selectOption(fixture.propertyId);
      await page.getByLabel("Unit", { exact: true }).selectOption(fixture.unitId);
      await page.locator("#household-name").fill("Synthetic reservation household");
      await page.getByLabel("First name", { exact: true }).fill("Synthetic");
      await page.getByLabel("Last name", { exact: true }).fill("Renter");
      await page.getByLabel("Email", { exact: true }).fill(fixture.renter.email);
      await page.locator("#rent-amount").fill("1200.00");
      await page.getByLabel("Start date", { exact: true }).fill(fixture.start);
      await page.getByLabel("First recurring charge date").fill(fixture.start);
      await page.locator("#signed-document").selectOption(fixture.pdf.versionId);
      const source = `/api/v1/documents/${fixture.pdf.documentId}/download?versionId=${fixture.pdf.versionId}`;
      await expect(page.getByRole("link", { name: "Download selected PDF" })).toHaveAttribute("href", source);
      const preview = await page.request.get(source);
      expect(preview.ok()).toBe(true);
      expect(digest(await preview.body())).toBe(fixture.pdf.digest);
      await page.getByRole("button", { name: "Review tenancy", exact: true }).click();
      await expect(page.getByText("Final review", { exact: true })).toBeVisible();
      const pending = capturePost(page, activationPath);
      await page.getByRole("button", { name: "Confirm and activate tenancy", exact: true }).click();
      const activated = await pending;
      expect(activated.status(), await activated.text()).toBe(201);
      expect(activated.request().postDataJSON()).toMatchObject({ lease: { startDate: fixture.start,
        signedDocumentId: fixture.pdf.documentId, signedDocumentVersionId: fixture.pdf.versionId }, openingBalanceMinor: 0 });
      const receipt: ScheduledReservation = await activated.json();
      expect(receipt).toMatchObject({ possessionStatus: "scheduled", signedDocumentVersionId: fixture.pdf.versionId });
      await expect(page.getByText("Tenancy scheduled", { exact: true })).toBeVisible();
      await publicListing(404);
      await page.getByRole("link", { name: "Tenancy closeout" }).click();
      await page.getByRole("link", { name: "Move-in handover" }).click();
      await expect(page).toHaveURL(`/app/tenancies/${receipt.tenancyId}/move-in`);
      return receipt;
    });

    const moveIn = `/app/tenancies/${recorded.tenancyId}/move-in`;
    const signedBefore = await test.step("retain the signed evidence and record the no-show without handover", async () => {
      await signIn(participant, fixture.renter.email, fixture.renter.password, agreementPath);
      await expect(participant.getByRole("link", { name: "Download signed package", exact: true })).toHaveAttribute("href", bundlePath);
      const bundle = await signedPackage();
      await page.getByLabel("Appointment date").fill(fixture.start);
      await page.getByRole("button", { name: "Plan or reschedule handover", exact: true }).click();
      await expect(page.getByText("Handover planned", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Record a no-show", exact: true })).toHaveCount(0);
      fixture.advancePropertyDay();
      await page.reload();
      const beforeNoShow = fixture.snapshot(recorded);
      expect(beforeNoShow.moveIn).toEqual({ state: "planned", version: 1, handedOverOn: null });
      const section = page.locator("section").filter({ has: page.getByRole("heading", { name: "Record a no-show", exact: true }) });
      const submit = section.getByRole("button", { name: "Record a no-show", exact: true });
      const retry = section.getByRole("button", { name: "Retry same move-in event", exact: true });
      const operationId = await section.locator('input[name="operationId"]').inputValue();
      await expect(section.locator('input[name="expectedActorId"]')).toHaveValue(fixture.owner.id);
      await expect(section.locator('input[name="expectedVersion"]')).toHaveValue("1");
      expect(fixture.readNoShowEvent(recorded, operationId)).toBeNull();

      const waypoint = `${moveIn}#move-in-event-2`;
      const actionUrl = (url: URL) => url.origin === baseURL && url.pathname === moveIn;
      const isMoveInAction = (request: Request) => request.method() === "POST"
        && Boolean(request.headers()["next-action"]) && actionUrl(new URL(request.url()));
      let attempted: Awaited<ReturnType<typeof readMoveInSubmission>> | undefined;
      let recordedNoShow: ReturnType<typeof fixture.readNoShowEvent> = null;
      const dropCommitted = async (route: Route) => {
        if (attempted || !isMoveInAction(route.request())) return route.fallback();
        try {
          attempted = await readMoveInSubmission(route.request());
          expect(attempted.fields.map(([, value]) => value)).toEqual(expect.arrayContaining([
            fixture.organizationId, fixture.owner.id, recorded.tenancyId, operationId, "1", "no_show", fixture.start,
          ]));
          expect((await route.fetch({ maxRedirects: 0, maxRetries: 0 })).status()).toBe(200);
          recordedNoShow = fixture.readNoShowEvent(recorded, operationId);
          expect(recordedNoShow).toEqual({
            actorId: fixture.owner.id, operationId, date: fixture.start, action: "no_show",
            receipt: { tenancyId: recorded.tenancyId, version: 2, state: "no_show" }, auditRows: 1, eventRows: 1,
          });
        } finally {
          await route.abort("connectionreset");
        }
      };
      await page.route(actionUrl, dropCommitted);
      try {
        await submit.click();
        await expect(section.getByRole("alert")).toHaveText("The move-in event could not be confirmed.");
        await expect(retry).toBeFocused();
        await expect(submit).toBeDisabled();
        await expect(section.locator('input[name="expectedVersion"]')).toHaveValue("1");
        await expect(page.locator("#move-in-event-2")).toHaveCount(0);
        const releaseReview = page.locator("section").filter({ has: page.getByRole("heading", { name: "Release this reservation", exact: true }) });
        await expect(releaseReview.getByRole("link", { name: "Verify with MFA", exact: true })).toBeVisible();
        await expect(releaseReview.getByRole("button", { name: "Release reservation", exact: true })).toHaveCount(0);
      } finally {
        await page.unroute(actionUrl, dropCommitted);
      }
      if (!attempted || !recordedNoShow) throw new Error("The no-show did not commit before the result was interrupted.");
      const committed = fixture.snapshot(recorded);
      expect(committed).toEqual({ ...beforeNoShow, moveIn: { state: "no_show", version: 2, handedOverOn: null } });

      const checkEvent = section.getByRole("link", { name: "Check saved move-in event (opens in a new tab)", exact: true });
      await expect(checkEvent).toHaveAttribute("href", waypoint);
      const [history] = await Promise.all([page.context().waitForEvent("page"), checkEvent.click()]);
      try {
        await expect(history).toHaveURL(waypoint);
        await expect(history.locator("#move-in-event-2")).toHaveText(`No-show recorded · ${fixture.start}`);
        expect(fixture.snapshot(recorded)).toEqual(committed);
      } finally {
        await history.close();
      }

      const replayed = page.waitForResponse((response) => isMoveInAction(response.request()));
      await retry.click();
      const replay = await replayed;
      expect(replay.status()).toBe(200);
      expect(await readMoveInSubmission(replay.request())).toEqual(attempted);
      await expect(page.locator("#move-in-event-2")).toHaveText(`No-show recorded · ${fixture.start}`);
      expect(fixture.readNoShowEvent(recorded, operationId)).toEqual(recordedNoShow);
      expect(fixture.snapshot(recorded)).toEqual(committed);
      await testInfo.attach("move-in-no-show-recovery", {
        contentType: "application/json",
        body: JSON.stringify({ tenancyId: recorded.tenancyId, operationId, date: fixture.start, version: 2,
          eventReceipts: 1, auditRows: 1, eventRows: 1, committedBeforeResponseLoss: true,
          identicalRequest: true, exactHistoryReadback: true, signedAndFinancialStatePreserved: true, noPhysicalHandover: true }),
      });
      await expect(page.getByText("No-show recorded", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Release this reservation", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Release reservation", exact: true })).toHaveCount(0);
      return bundle;
    });

    const prior = fixture.snapshot(recorded);
    expect(prior).toMatchObject({ tenancyStatus: "scheduled", termStart: fixture.start, termEnd: null,
      signedVersion: fixture.pdf.versionId, filedTenancy: recorded.tenancyId,
      schedule: { status: "active", firstDue: fixture.start, nextRun: fixture.start },
      moveIn: { state: "no_show", version: 2, handedOverOn: null },
      financial: { charges: 0, attempts: 0, payments: 0, journals: 0, deposits: 0 },
      closeoutRows: 0, receipt: null, auditRows: 0, eventRows: 0 });

    const releaseReplay = await test.step("require genuine MFA and recover the exact committed release after a lost response", async () => {
      const aalOne = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
      expect((await aalOne.auth.signInWithPassword({ email: fixture.owner.email, password: fixture.owner.password })).error).toBeNull();
      const denied = await aalOne.rpc("release_unstarted_tenancy_reservation", { p_organization_id: fixture.organizationId,
        p_tenancy_id: recorded.tenancyId, p_expected_move_in_version: 2, p_operation_id: randomUUID(),
        p_evidence_reference: evidence, p_confirmed: true });
      expect(denied.error?.message).toBe("MFA_REQUIRED");
      expect(fixture.snapshot(recorded)).toEqual(prior);

      await enterMfa(page, moveIn);
      const release = page.locator("form").filter({ has: page.getByRole("button", { name: "Release reservation", exact: true }) });
      const submit = release.getByRole("button", { name: "Release reservation", exact: true });
      const retry = release.getByRole("button", { name: "Retry same release", exact: true });
      const reference = release.getByLabel("Cancellation record reference");
      const confirmation = release.getByRole("checkbox", { name: "I have authority to record this cancellation, and the household never received possession." });
      const operationId = await release.locator('input[name="operationId"]').inputValue();
      await expect(release.locator('input[name="expectedVersion"]')).toHaveValue("2");
      await expect(release.locator('input[name="expectedActorId"]')).toHaveValue(fixture.owner.id);
      await reference.fill(evidence);
      await confirmation.check();
      const actionUrl = (url: URL) => url.origin === baseURL && url.pathname === moveIn;
      const isRelease = (request: Request) => request.method() === "POST" && request.headers()["next-action"] && actionUrl(new URL(request.url()));
      let submitted: Awaited<ReturnType<typeof readMoveInSubmission>> | undefined;
      let committed: ReturnType<typeof fixture.snapshot> | undefined;
      const loseFirstResponse = async (route: Route) => {
        if (submitted || !isRelease(route.request())) return route.fallback();
        try {
          submitted = await readMoveInSubmission(route.request());
          const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(upstream.status()).toBe(200);
          committed = fixture.snapshot(recorded);
          expect(committed).toEqual({ ...prior, tenancyStatus: "closed", leaseStatus: "terminated",
            schedule: { ...prior.schedule, status: "ended", nextRun: null },
            receipt: { version: 2, reference: evidence, operationId, exactOwner: true, releasedAt: expect.any(String) }, auditRows: 1, eventRows: 1 });
        } finally {
          await route.abort("connectionreset");
        }
      };
      await page.route(actionUrl, loseFirstResponse);
      try {
        await submit.click();
        await expect(page.getByRole("alert").filter({ hasText: "The reservation release could not be confirmed." })).toBeVisible();
        await expect(retry).toBeFocused();
        await expect(reference).toHaveValue(evidence);
        await expect(reference).toBeDisabled();
        await expect(confirmation).toBeChecked();
        await expect(confirmation).toBeDisabled();
        await expect(submit).toBeDisabled();
        const readback = release.getByRole("link", { name: "Check reservation record", exact: true });
        await expect(readback).toHaveAttribute("href", `${moveIn}#reservation-release`);
        const popup = page.waitForEvent("popup");
        await readback.click();
        const checked = await popup;
        try {
          await expect(checked).toHaveURL(`${moveIn}#reservation-release`);
          await expect(checked.locator("#reservation-release").getByText(`Cancellation record ${evidence}`, { exact: true })).toBeVisible();
          await expect(checked.getByRole("button", { name: "Release reservation", exact: true })).toHaveCount(0);
        } finally {
          await checked.close();
        }
        await expect(submit).toBeDisabled();
      } finally {
        await page.unroute(actionUrl, loseFirstResponse);
      }
      if (!submitted || !committed?.receipt) throw new Error("The original release did not commit before its response was lost.");
      const replayResponse = page.waitForResponse((response) => Boolean(isRelease(response.request())));
      await retry.click();
      const replay = await replayResponse;
      expect(replay.status()).toBe(200);
      expect(await readMoveInSubmission(replay.request())).toEqual(submitted);
      await expect(page.getByRole("heading", { name: "Reservation released", exact: true })).toBeVisible();
      await expect(page.getByText(`Cancellation record ${evidence}`, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Release reservation", exact: true })).toHaveCount(0);
      expect(fixture.snapshot(recorded)).toEqual(committed);
      await page.getByRole("link", { name: "Back to tenancy" }).click();
      await expect(page.getByText("Reservation released", { exact: true })).toBeVisible();
      return { exactActionReplay: true, exactScopedReadback: true, originalReleasedAt: committed.receipt.releasedAt, operationId };
    });

    await test.step("verify stopped rent, preserved evidence and permitted future publication", async () => {
      const completed = fixture.snapshot(recorded);
      expect(fixture.generateAfterRelease(recorded).generatedCount).toBe(0);
      expect(await signedPackage()).toEqual(signedBefore);
      await publicListing(404);
      await page.goto(`/app/rentals/${fixture.unitId}/listing`);
      const available = page.getByLabel("Available on");
      const oldDate = await available.inputValue();
      const publish = page.getByRole("button", { name: "Publish share link" });
      await expect(publish).toBeEnabled();
      await expect(async () => {
        await available.fill(oldDate);
        await available.fill(fixture.availableAfter);
        await expect(publish).toBeDisabled({ timeout: 1_000 });
      }).toPass({ timeout: 10_000 });
      const saving = capturePost(page, "/api/v1/rental-listings");
      await page.getByRole("button", { name: "Save draft" }).click();
      const saved = await saving;
      expect(saved.status()).toBe(200);
      expect(saved.request().postDataJSON()).toMatchObject({ details: { availableOn: fixture.availableAfter } });
      await expect(page.getByText(/^Listing draft saved/)).toBeVisible();
      const publishing = capturePost(page, "/api/v1/rental-listings/status");
      await publish.click();
      const publication = await publishing;
      expect(publication.ok()).toBe(true);
      expect(await publication.json()).toMatchObject({ publicId: fixture.listing.publicId, status: "published" });
      await publicListing(200, fixture.availableAfter);
      expect(fixture.snapshot(recorded)).toEqual(completed);
    });

    const path = testInfo.outputPath("reservation-release-evidence.json");
    await writeFile(path, JSON.stringify({ postgres: fixture.postgres, realOwnerMfa: true, aalOneWriteDenied: true,
      moveInVersion: 2, physicalHandover: false, recordedHandback: false, chargeScheduleEnded: true, futureChargesGenerated: 0,
      signedPdfAndEvidencePreserved: true, releaseAuditEvents: 1, releaseOutboxEvents: 1, financialRecords: prior.financial,
      listingStatuses, futureAvailableOn: fixture.availableAfter, releaseReplay }, null, 2) + "\n");
    await testInfo.attach("reservation release readback", { path, contentType: "application/json" });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("a funded reservation requires review after a no-show and retains its booked records", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareReservationRelease();
  const receivableMinor = 11500;
  const depositMinor = 25000;
  await signIn(page, fixture.owner.email, fixture.owner.password, recordLease);
  const activation = await page.request.post(activationPath, {
    headers: { "idempotency-key": randomUUID() },
    data: { organizationId: fixture.organizationId, propertyId: fixture.propertyId, unitId: fixture.unitId,
      openingBalanceMinor: receivableMinor, firstChargeDueDate: fixture.start,
      household: { displayName: "Synthetic funded reservation", members: [{ firstName: "Synthetic", lastName: "Renter",
        email: fixture.renter.email, primaryContact: true, financiallyResponsible: true }] },
      lease: { source: "operator_supplied", startDate: fixture.start, rentAmountMinor: 120000, currencyCode: "USD", rentFrequency: "monthly",
        signedDocumentId: fixture.pdf.documentId, signedDocumentVersionId: fixture.pdf.versionId },
    },
  });
  expect(activation.status(), await activation.text()).toBe(201);
  const recorded = await activation.json() as ScheduledReservation;
  expect(recorded).toMatchObject({ possessionStatus: "scheduled", signedDocumentVersionId: fixture.pdf.versionId });
  fixture.recordExternalDeposit(recorded, depositMinor);

  const tenancy = `/app/tenancies/${recorded.tenancyId}`;
  const pdf = `/api/v1/documents/${fixture.pdf.documentId}/download?versionId=${fixture.pdf.versionId}`;
  async function signedPdfDigest(viewer: Page) {
    const file = await viewer.request.get(pdf);
    expect(file.status()).toBe(200);
    return digest(await file.body());
  }
  const originalPdf = await signedPdfDigest(page);
  expect(originalPdf).toBe(fixture.pdf.digest);
  await page.goto(`${tenancy}/move-in`);
  await page.getByLabel("Appointment date").fill(fixture.start);
  await page.getByRole("button", { name: "Plan or reschedule handover", exact: true }).click();
  await expect(page.getByText("Handover planned", { exact: true })).toBeVisible();
  fixture.advancePropertyDay();
  await page.reload();
  await page.getByRole("button", { name: "Record a no-show", exact: true }).click();
  await expect(page.getByText("No-show recorded", { exact: true })).toBeVisible();
  const blockers = page.getByRole("region", { name: "Financial review required" });
  await expect(blockers.getByText("Ledger entries", { exact: true })).toBeVisible();
  await expect(blockers.getByText("External deposit records", { exact: true })).toBeVisible();
  await expect(blockers.getByRole("link", { name: "Review tenancy accounting" })).toHaveAttribute("href", `${tenancy}/closeout#tenancy-accounting`);
  await expect(blockers.getByRole("link", { name: "Review security deposit" })).toHaveAttribute("href", `${tenancy}/closeout#tenancy-deposit`);
  await expect(page.getByRole("button", { name: "Release reservation", exact: true })).toHaveCount(0);
  const before = fixture.fundedSnapshot(recorded);
  expect(before).toMatchObject({ reservation: { tenancyStatus: "scheduled", signedVersion: fixture.pdf.versionId,
    moveIn: { state: "no_show", version: 2, handedOverOn: null },
    financial: { charges: 0, attempts: 0, payments: 0, journals: 2, deposits: 2 },
    schedule: { status: "active", firstDue: fixture.start, nextRun: fixture.start },
    closeoutRows: 0, receipt: null, auditRows: 0, eventRows: 0 },
  accounting: { receivableMinor, providerCounters: { connections: 0, paymentWebhooks: 0, settlements: 0, deliveries: 0 } },
  deposit: { heldMinor: String(depositMinor), obligationMinor: String(depositMinor) } });

  const owner = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
  expect((await owner.auth.signInWithPassword({ email: fixture.owner.email, password: fixture.owner.password })).error).toBeNull();
  const factor = await owner.auth.mfa.enroll({ factorType: "totp" });
  if (factor.error || !factor.data) throw new Error("A disposable owner authenticator could not be enrolled.");
  const remaining = 30_000 - Date.now() % 30_000;
  if (remaining < 1_500) await sleep(remaining + 150);
  const verified = await owner.auth.mfa.challengeAndVerify({ factorId: factor.data.id, code: authenticatorCode(factor.data.totp.secret) });
  expect(verified.error).toBeNull();
  expect((await owner.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel).toBe("aal2");
  const denied = await owner.rpc("release_unstarted_tenancy_reservation", { p_organization_id: fixture.organizationId,
    p_tenancy_id: recorded.tenancyId, p_expected_move_in_version: 2, p_operation_id: randomUUID(),
    p_evidence_reference: "Synthetic funded cancellation decision", p_confirmed: true });
  expect(denied.error?.message).toBe("RESERVATION_RELEASE_FINANCIAL_REVIEW_REQUIRED");
  expect(fixture.fundedSnapshot(recorded)).toEqual(before);

  // Establish browser authentication again after enrolling MFA from the separate SDK session.
  const renewedOwner = await browser.newContext({ baseURL });
  try {
    const viewer = await renewedOwner.newPage();
    await signIn(viewer, fixture.owner.email, fixture.owner.password, `${tenancy}/move-in`);
    const retainedPdf = await signedPdfDigest(viewer);
    expect(retainedPdf).toBe(originalPdf);
    await testInfo.attach("funded-reservation-release-evidence.json", { contentType: "application/json", body: JSON.stringify({
      postgres: fixture.postgres, realOwnerMfa: true, scheduledNoShowRetained: true, ledgerAndDepositBlockersVisible: true,
      signedPdfSha256: originalPdf, signedPdfSha256AfterDeniedRelease: retainedPdf,
      receivableMinor, externalDepositHeldMinor: depositMinor, unchangedReadback: true,
      releaseAuditEvents: 0, releaseOutboxEvents: 0, providerCounters: before.accounting.providerCounters,
    }) });
  } finally {
    await renewedOwner.close();
  }
});
