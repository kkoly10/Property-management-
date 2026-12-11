import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";

type Invitation = { email: string; token: string };
type JointFixture = { agreementId: string; sourceVersionId: string; sha: string; invitations: [Invitation, Invitation] };
type CapturedMail = { recipient: string; text: string };

function fixtureCommand(command: "seed" | "inspect", id?: string) {
  return JSON.parse(execFileSync(process.execPath, [
    "scripts/seed-joint-agreement-browser-fixture.mjs", command, ...(id ? [id] : []),
  ], { encoding: "utf8", timeout: 45000, stdio: ["ignore", "pipe", "pipe"] }));
}

function fixtureMail(): CapturedMail[] {
  try {
    return readFileSync(process.env.CRECY_JOINT_AGREEMENT_MAILBOX!, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return [];
  }
}

async function openSyntheticSigningLink(page: Page, href: string) {
  try {
    await page.goto(href);
  } catch {
    throw new Error("Could not open the scoped local signing link.");
  }
  await expect.poll(() => new URL(page.url()).hash === "", { message: "Signing credential removed from the URL" }).toBe(true);
}

async function claimClick(page: Page, status: number, spanish = false) {
  const submitted = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/rental-agreements/claim"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: spanish ? "Continuar al contrato" : "Continue to agreement", exact: true }).click();
  const response = await submitted;
  expect(response.status(), "exact signing-access response").toBe(status);
  return response.json();
}

async function sign(page: Page, name: string, signatureCount: string, spanish = false) {
  await page.getByLabel(spanish ? "Nombre legal completo" : "Full legal name").fill(name);
  await page.getByLabel("I have read this version of the agreement PDF.").check();
  await page.getByLabel(/I consent to the use of electronic records/).check();
  await page.getByLabel(/I intend my electronic signature to bind me/).check();
  await page.getByRole("button", { name: spanish ? "Firma el contrato" : "Sign agreement", exact: true }).click();
  await expect(page.getByText(signatureCount, { exact: false })).toBeVisible();
}

test("two first-time named renters verify separate links and execute one exact agreement", async ({ browser, baseURL }, testInfo) => {
  const seed = fixtureCommand("seed") as JointFixture;
  const inspect = () => fixtureCommand("inspect", seed.agreementId);
  expect(inspect()).toMatchObject({ status: "open", signatures: 1, pendingClaims: 2, namedAuthAccounts: 0, residentRelationships: 0 });
  const path = "/documents/agreements/" + seed.agreementId;
  const artifacts = `/api/v1/rental-agreements/${seed.agreementId}/artifacts?surface=participant`;
  const recipients = new Set(seed.invitations.map((invite) => invite.email));
  const captured = () => fixtureMail().filter((mail) => recipients.has(mail.recipient));
  const contexts = await Promise.all(seed.invitations.map(() => browser.newContext({
    baseURL, viewport: { width: 390, height: 844 },
  })));
  const allowedOrigins = new Set([new URL(baseURL!).origin, new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin]);
  try {
    await Promise.all(contexts.map((context) => context.route("**/*", async (route) => {
      if (allowedOrigins.has(new URL(route.request().url()).origin)) await route.continue();
      else await route.abort();
    })));
    const [primary, coLessee] = await Promise.all(contexts.map((context) => context.newPage()));
    const pages = [primary, coLessee];

    await test.step("each initial invitation requests its own mailbox proof", async () => {
      for (const [index, invitation] of seed.invitations.entries()) {
        const page = pages[index];
        await openSyntheticSigningLink(page, `/documents/agreements/claim#token=${invitation.token}`);
        await expect(page.getByRole("button", { name: "Continue to agreement" })).toBeVisible();
        await expect(page).toHaveURL(/\/documents\/agreements\/claim$/);
        expect(captured().length).toBe(index);
        if (index === 0) {
          await page.getByRole("button", { name: "Español (México)", exact: true }).click();
          await expect(page).toHaveURL("/documents/agreements/claim?lang=es-MX");
          expect(captured()).toHaveLength(0);
        }
        expect(await claimClick(page, 202, index === 0)).toEqual({ emailRequested: true });
        expect((await page.request.get(artifacts + "&kind=source")).status()).toBe(401);
      }
      expect(captured().map((mail) => mail.recipient).sort()).toEqual([...recipients].sort());
      expect(inspect()).toMatchObject({
        status: "open", signatures: 1, pendingClaims: 2, namedAuthAccounts: 2, verifiedNamedAccounts: 0, exactVerifiedClaims: 0,
      });
    });

    const links = seed.invitations.map((invitation, index) => {
      const text = captured().find((mail) => mail.recipient === invitation.email)?.text;
      const scoped = (text?.match(/http:\/\/\S+/g) ?? [])
        .filter((candidate) => URL.canParse(candidate))
        .map((candidate) => new URL(candidate))
        .filter((url) => url.origin === baseURL && !url.username && !url.password
          && url.pathname === path + "/claim" && url.search === (index === 0 ? "?lang=es-MX" : "")
          && /^#sign_in=[A-Za-z0-9_-]{1,1024}\.[A-Za-z0-9_-]{43}$/.test(url.hash));
      if (scoped.length !== 1) throw new Error("The synthetic mailbox requires exactly one signing link on the compiled local origin.");
      return scoped[0].href;
    });
    expect(new Set(links).size).toBe(2);

    await test.step("the first renter independently confirms their identity and signs their version", async () => {
      await openSyntheticSigningLink(primary, links[0]);
      await expect(primary.getByRole("button", { name: "Continuar al contrato" })).toBeVisible();
      await expect(primary).toHaveURL(path + "/claim?lang=es-MX");
      expect(inspect()).toMatchObject({ pendingClaims: 2, exactVerifiedClaims: 0 });
      expect(await claimClick(primary, 200, true)).toMatchObject({ agreementId: seed.agreementId, claimed: true });
      await expect(primary).toHaveURL(path + "?lang=es-MX");
      await expect(primary.getByRole("heading", { name: "Firma como inquilino" })).toBeVisible();
      await expect(primary.getByRole("link", { name: "Descarga el PDF del contrato", exact: true }))
        .toHaveAttribute("href", artifacts + "&kind=source");
      const consent = primary.getByLabel(/I consent to the use of electronic records/);
      await expect(consent.locator("xpath=ancestor::label[1]")).toHaveAttribute("lang", "en-US");
      const source = await primary.request.get(artifacts + "&kind=source");
      expect(source.status()).toBe(200);
      expect(createHash("sha256").update(await source.body()).digest("hex")).toBe(seed.sha);
      await sign(primary, "Test Applicant", "2 de 3 firmas", true);
      expect(inspect()).toMatchObject({ status: "open", signatures: 2, pendingClaims: 1, verifiedNamedAccounts: 1, exactVerifiedClaims: 1 });
    });

    await test.step("the signed-in primary renter cannot consume the other renter's link", async () => {
      await openSyntheticSigningLink(primary, links[1]);
      expect(await claimClick(primary, 404)).toEqual({ error: "This signing invitation is unavailable to your account." });
      expect(inspect()).toMatchObject({ status: "open", pendingClaims: 1, exactVerifiedClaims: 1, distinctClaimants: 1 });
      expect(captured()).toHaveLength(2);
    });

    await test.step("the second identity claims separately and executes the immutable package", async () => {
      await openSyntheticSigningLink(coLessee, links[1]);
      expect(await claimClick(coLessee, 200)).toMatchObject({ agreementId: seed.agreementId, claimed: true });
      await expect(coLessee).toHaveURL(path);
      await expect(coLessee.getByText(/2 of 3 signed/)).toBeVisible();
      await sign(coLessee, "Other Renter", "3 of 3 signed");
      await expect(coLessee.getByRole("heading", { name: "Signed agreement receipt" })).toBeVisible();
      const bundle = await coLessee.request.get(artifacts + "&kind=bundle");
      expect(bundle.status()).toBe(200);
      const files = unzipSync(await bundle.body());
      expect(createHash("sha256").update(files["rental-agreement.pdf"]).digest("hex")).toBe(seed.sha);
      const evidence = JSON.parse(strFromU8(files["signature-record.json"]));
      expect(evidence).toMatchObject({ agreementId: seed.agreementId, sourceVersionId: seed.sourceVersionId, sourceSha256: seed.sha });
      expect(evidence.signatures.map((signature: { name: string }) => signature.name).sort())
        .toEqual(["Fixture landlord", "Other Renter", "Test Applicant"].sort());
      expect(evidence.signatures.map((signature: { capacity: string }) => signature.capacity).sort())
        .toEqual(["landlord", "lessee", "lessee"]);
      expect(evidence.signatures.map((signature: { consentVersion: string }) => signature.consentVersion))
        .toEqual(Array(3).fill("esign_consent@1.0.0#260463bcf84a7827"));
      const outcome = inspect();
      expect(outcome).toMatchObject({
        status: "executed", sourceVersionId: seed.sourceVersionId, sourceSha256: seed.sha, signatures: 3,
        pendingClaims: 0, namedAuthAccounts: 2, verifiedNamedAccounts: 2, exactVerifiedClaims: 2, distinctClaimants: 2,
        approvedTermsSha256: evidence.approvedTermsSha256, executionEvents: 1, residentRelationships: 0,
      });
      const file = testInfo.outputPath("joint-agreement-native-evidence.json");
      await writeFile(file, JSON.stringify(outcome, null, 2) + "\n");
      await testInfo.attach("joint agreement native evidence", { path: file, contentType: "application/json" });
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
