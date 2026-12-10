import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { seedOperatorRentalAgreementQueue, seedParticipantRentalAgreementHistory } from "../scripts/operator-rental-agreement-queue-fixture.mjs";
import { syntheticPdf } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

const readiness = "/settings/organization-closure";
const operatorInbox = "/app/agreements";
const renterInbox = "/documents/agreements";
const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const database = process.env.CRECY_AGREEMENT_QUEUE_E2E_DB_URL!;

function nativeSql(statement: string) {
  if (new URL(api).hostname !== "127.0.0.1" || new URL(database).hostname !== "127.0.0.1"
    || new URL(api).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Agreement queue qualification requires a disposable loopback stack.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database, "-f", "-"], { env, input: statement, encoding: "utf8", timeout: 15_000 });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return result.stdout.trim();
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

test("an owner finds the oldest closure-blocking agreement while a renter keeps the named inbox", async ({ page, browser, baseURL }, testInfo) => {
  const postgres = nativeSql("show server_version;");
  expect(postgres).toMatch(/^17\./);
  const admin = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const identity = async (label: string) => {
    const email = `agreement-queue-${label}-${randomUUID()}@example.invalid`;
    const password = `fixture-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user?.email_confirmed_at) throw new Error("Synthetic verified identity missing.");
    return { id: created.data.user.id, email, password };
  };
  const [owner, renter, unrelated] = await Promise.all([identity("owner"), identity("renter"), identity("unrelated")]);
  const pdf = syntheticPdf("Recipient agreement paging fixture");
  const sourceSha256 = createHash("sha256").update(pdf).digest("hex");
  const fixtures = seedOperatorRentalAgreementQueue(nativeSql, { owner: owner.id, renter: renter.id }, {
    sourceSha256, sourceSizeBytes: pdf.byteLength,
  });
  const expectedOpen = [fixtures.siblingAgreement, ...fixtures.open];
  const oldestTitle = "Visible property signing request 123";

  await test.step("open the live closure blocker after local owner MFA", async () => {
    await signIn(page, owner.email, owner.password, readiness);
    await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open rental agreements" })).toHaveCount(0);
    await page.getByRole("link", { name: "Continue to security check" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === readiness);
    await page.getByRole("button", { name: "Set up authenticator" }).click();
    await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
    const secret = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
    if (!secret) throw new Error("Synthetic authenticator secret missing.");
    const remaining = 30_000 - Date.now() % 30_000;
    if (remaining < 1_500) await sleep(remaining + 150);
    await page.getByLabel("Six-digit code").fill(authenticatorCode(secret));
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(readiness);
    const blocker = page.getByRole("link", { name: "Open rental agreements", exact: true });
    await expect(blocker.locator("xpath=../following-sibling::dd")).toHaveText("124");
    await blocker.click();
    await expect(page).toHaveURL(operatorInbox + "?view=open");
  });

  await test.step("page the exact older open agreements, preserve issuance, and open the oldest detail", async () => {
    const agreements = page.locator(`a[href^="${operatorInbox}/"]`);
    for (let offset = 0; offset < expectedOpen.length; offset += 20) {
      const ids = expectedOpen.slice(offset, offset + 20);
      await expect(page.getByRole("link", { name: "Open (124)", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("link", { name: "History (120)", exact: true })).toBeVisible();
      await expect(agreements).toHaveCount(ids.length);
      expect(await agreements.evaluateAll((links) => links.map((link) => link.getAttribute("href")))).toEqual(ids.map((id) => `${operatorInbox}/${id}`));
      if (offset + 20 < expectedOpen.length) {
        await page.getByRole("link", { name: "Next page", exact: true }).click();
        await expect(page).toHaveURL((url) => url.searchParams.get("after") === `open.${ids.at(-1)}`);
      }
    }
    await expect(page.getByRole("link", { name: "Next page", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Create a signing request", exact: true })).toBeVisible();
    await page.getByRole("link", { name: new RegExp(oldestTitle) }).click();
    await expect(page).toHaveURL(`${operatorInbox}/${fixtures.oldest}`);
    await expect(page.getByRole("heading", { name: oldestTitle, exact: true })).toBeVisible();
    await expect(page.getByText("Awaiting signatures · 0 of 2 signed", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download agreement PDF", exact: true }))
      .toHaveAttribute("href", `/api/v1/rental-agreements/${fixtures.oldest}/artifacts?surface=operator&kind=source`);
  });

  await test.step("switch to history and recover from an unavailable cursor", async () => {
    await page.getByRole("link", { name: "Back to rental agreements", exact: true }).click();
    await page.getByRole("link", { name: "History (120)", exact: true }).click();
    await expect(page).toHaveURL(operatorInbox + "?view=history");
    await expect(page.getByRole("link", { name: "History (120)", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(/^Expired ·/).first()).toBeVisible();
    await page.goto(`${operatorInbox}?view=open&after=open.${fixtures.otherAgreement}`);
    await expect(page.getByText("The requested page is unavailable.", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Return to the first page", exact: true }).click();
    await expect(page).toHaveURL(operatorInbox + "?view=open");
    await expect(page.getByRole("link", { name: "Open (124)", exact: true })).toHaveAttribute("aria-current", "page");
  });

  const renterContext = await browser.newContext({ baseURL });
  let participantRows = 0;
  try {
    const resident = await renterContext.newPage();
    await test.step("read only the named agreement from the existing participant inbox", async () => {
      await signIn(resident, renter.email, renter.password, renterInbox);
      await expect(resident.getByRole("navigation", { name: "Queue filters" })).toHaveCount(0);
      const named = resident.getByRole("link", { name: new RegExp(oldestTitle) });
      await expect(named).toHaveAttribute("href", `${renterInbox}/${fixtures.oldest}`);
      await expect(resident.locator(`a[href^="${renterInbox}/"]`).filter({ hasText: "signing request" })).toHaveCount(1);
      await named.click();
      await expect(resident).toHaveURL(`${renterInbox}/${fixtures.oldest}`);
      await expect(resident.getByRole("heading", { name: oldestTitle, exact: true })).toBeVisible();
      await expect(resident.getByRole("heading", { name: "Sign as renter", exact: true })).toBeVisible();
    });

    await test.step("page named signing history and reopen the original executed PDF", async () => {
      const sourcePath = `organizations/${fixtures.home.org}/unit/${fixtures.home.unit}/${fixtures.home.version}/fixture.pdf`;
      const upload = await admin.storage.from("private-documents").upload(sourcePath, pdf, { contentType: "application/pdf" });
      expect(upload.error).toBeNull();
      const expected = seedParticipantRentalAgreementHistory(nativeSql, fixtures, sourceSha256);
      await resident.setViewportSize({ width: 390, height: 820 });
      await resident.goto(`${renterInbox}?after=${fixtures.siblingAgreement}`);
      await expect(resident.getByText("The requested page is unavailable.", { exact: true })).toBeVisible();
      await resident.getByRole("link", { name: "Return to the first page" }).click();
      await expect(resident).toHaveURL(renterInbox);
      const agreements = resident.locator(`a[href^="${renterInbox}/"]`).filter({ hasText: "signing request" });
      for (let offset = 0; offset < expected.length; offset += 20) {
        const ids = expected.slice(offset, offset + 20);
        await expect(agreements).toHaveCount(ids.length);
        expect(await agreements.evaluateAll((links) => links.map((link) => link.getAttribute("href")))).toEqual(ids.map((id) => `${renterInbox}/${id}`));
        if (offset + 20 < expected.length) {
          await resident.getByRole("link", { name: "Next page", exact: true }).click();
          await expect(resident).toHaveURL((url) => url.searchParams.get("after") === ids.at(-1));
        }
      }
      await expect(resident.getByRole("link", { name: "Next page", exact: true })).toHaveCount(0);
      await resident.getByRole("link", { name: new RegExp(oldestTitle) }).click();
      await expect(resident.getByText("All parties signed · 2 of 2 signed", { exact: true })).toBeVisible();
      const source = `/api/v1/rental-agreements/${fixtures.oldest}/artifacts?surface=participant&kind=source`;
      await expect(resident.getByRole("link", { name: "Download agreement PDF", exact: true })).toHaveAttribute("href", source);
      const download = await resident.request.get(source);
      expect(download.ok()).toBe(true);
      expect(createHash("sha256").update(await download.body()).digest("hex")).toBe(sourceSha256);
      const unrelatedContext = await browser.newContext({ baseURL });
      try {
        const outsider = await unrelatedContext.newPage();
        await signIn(outsider, unrelated.email, unrelated.password, renterInbox);
        expect((await outsider.request.get(source)).status()).toBe(404);
      } finally {
        await unrelatedContext.close();
      }
      participantRows = expected.length;
    });
  } finally {
    await renterContext.close();
  }
  const path = testInfo.outputPath("operator-agreement-queue-evidence.json");
  await writeFile(path, JSON.stringify({ postgres, ownerMfa: true, liveClosureCount: 124, exactOpenVisited: expectedOpen.length,
    openPages: Math.ceil(expectedOpen.length / 20), historyTotal: 120, oldestOpenReached: true,
    crossWorkspaceCursorRecovered: true, namedParticipantInbox: true, participantRows, exactParticipantPdf: true,
    participantForeignCursorRecovered: true, participantArtifactDeniedToUnrelatedAccount: true }, null, 2) + "\n");
  await testInfo.attach("operator agreements queue", { path, contentType: "application/json" });
});
