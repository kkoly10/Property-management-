import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

type Source = { documentId: string; versionId: string; sha: string };
type Review = { applicationId: string; unitId: string; setupId: string; setupRevision: number; sources: [Source, Source];
  ownerEmail: string; unrelatedEmail: string; password: string };
type Readback = { status: string; applicationVersion: number; setupId: string; setupRevision: number; agreements: number; signingJobs: number; deliveries: number };
type ReissueReadback = {
  status: "open" | "expired"; applicationId: string; setupId: string; setupRevision: number; sourceVersionId: string; sourceSha256: string;
  evidenceSha256: string | null; signatures: { actor: string; signedAt: string; consentVersion: string }[];
  invitations: { slotId: string; jobId: string; recipientDigest: string; credentialDigest: string; status: string; claimedBy: string | null }[];
  issueAudits: number; issueEvents: number; filings: number; tenancies: number; deliveries: number; expiredClaimDenials?: boolean[];
};

function fixture<T>(command: "seed-review" | "seed-joint-review" | "inspect-review" | "expire-review" | "inspect-reissue", args: string[], input?: string): T {
  return JSON.parse(execFileSync(process.execPath, ["scripts/seed-joint-agreement-browser-fixture.mjs", command, ...args], {
    encoding: "utf8", timeout: 45_000, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], input,
  })) as T;
}

const fileUrl = (source: Source) => `/api/v1/documents/${source.documentId}/download?versionId=${source.versionId}`;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function verifySelectedPdf(page: Page, source: Source, bytes: Buffer, apiOrigin: string) {
  const link = page.getByRole("link", { name: "Download selected PDF", exact: true });
  await expect(link).toHaveAttribute("href", fileUrl(source));
  const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(new URL(file.url()).origin).toBe(apiOrigin);
  const downloaded = await readFile(await file.path());
  expect(downloaded).toEqual(bytes);
  expect(digest(downloaded)).toBe(source.sha);
}

test("a verified owner reviews exact application PDFs before issuing an agreement", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3277");
  const pdfs = [syntheticPdf("Application review original"), syntheticPdf("Application review alternate")];
  const review = fixture<Review>("seed-review", [], JSON.stringify(pdfs.map((pdf) => pdf.toString("base64"))));
  const inspect = () => fixture<Readback>("inspect-review", [review.applicationId]);
  const before = inspect();
  expect(before).toMatchObject({ status: "lease_preparation", setupId: review.setupId, setupRevision: review.setupRevision,
    agreements: 0, signingJobs: 0 });
  const path = `/app/rentals/${review.unitId}/applications/${review.applicationId}/agreement`;
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin;
  const origins = new Set([baseURL, api]);
  await page.context().route("**/*", (route) => origins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await signIn(page, review.ownerEmail, review.password, path);
  const options = page.getByRole("combobox", { name: "Agreement PDF version" });
  const download = page.getByRole("link", { name: "Download selected PDF", exact: true });
  const issue = page.getByRole("button", { name: "Send agreement for signature", exact: true });
  await expect(options).toHaveCount(0);
  await expect(download).toHaveCount(0);
  await page.getByRole("link", { name: "Verify with MFA to issue an agreement" }).click();
  await enrollLocalAuthenticator(page);
  await expect(page).toHaveURL(path);
  await expect(options).toBeVisible();
  await expect(issue).toBeDisabled();
  await expect(download).toHaveCount(0);
  const selectable = options.locator('option:not([value=""])');
  await expect(selectable).toHaveCount(2);
  expect((await selectable.evaluateAll((items) => items.map((item) => (item as HTMLOptionElement).value))).sort())
    .toEqual(review.sources.map((source) => source.versionId).sort());

  const [first, alternate] = review.sources;
  const days = page.getByRole("spinbutton", { name: "Days to sign" });
  const authority = page.getByRole("checkbox", { name: /I have authority to sign/ });
  const terms = page.getByRole("checkbox", { name: /The lease terms above match this PDF/ });
  await days.fill("9");
  await options.selectOption(first.versionId);
  await verifySelectedPdf(page, first, pdfs[0], api);
  await authority.check();
  await terms.check();
  await options.selectOption(alternate.versionId);
  await expect(authority).not.toBeChecked();
  await expect(terms).not.toBeChecked();
  await expect(days).toHaveValue("9");
  await verifySelectedPdf(page, alternate, pdfs[1], api);

  const unrelated = await browser.newContext({ baseURL });
  try {
    await unrelated.route("**/*", (route) => origins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    const outsider = await unrelated.newPage();
    await signIn(outsider, review.unrelatedEmail, review.password, "/onboarding/organization");
    await outsider.goto(path);
    await expect(outsider).toHaveURL(/\/onboarding\/organization$/);
    const denied = await outsider.request.get(fileUrl(first), { maxRedirects: 0 });
    expect(denied.status()).toBe(404);
    expect(await denied.json()).toEqual({ error: "No scanned version is available." });
  } finally {
    await unrelated.close();
  }

  const after = inspect();
  expect(after).toEqual(before);
  await testInfo.attach("exact application PDFs reviewed before issuance", {
    body: JSON.stringify({ applicationId: review.applicationId, sources: review.sources, approvalsReset: true,
      signingWindowRetained: 9, unrelatedExactDownloadDenied: 404, before, after }, null, 2),
    contentType: "application/json",
  });
});

test("a verified owner replaces an expired partially signed application agreement", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3277");
  const pdfs = [syntheticPdf("Original jointly reviewed agreement"), syntheticPdf("Replacement jointly reviewed agreement")];
  const review = fixture<Review>("seed-joint-review", [], JSON.stringify(pdfs.map((pdf) => pdf.toString("base64"))));
  const inspect = (agreementId: string) => fixture<ReissueReadback>("inspect-reissue", [agreementId]);
  const readSetup = () => fixture<Readback>("inspect-review", [review.applicationId]);
  const setupPath = `/app/rentals/${review.unitId}/applications/${review.applicationId}/agreement`;
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin;
  const allowed = new Set([baseURL, api]);
  await page.context().route("**/*", (route) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await signIn(page, review.ownerEmail, review.password, setupPath);
  const issue = page.getByRole("button", { name: "Send agreement for signature", exact: true });
  await expect(issue).toHaveCount(0);
  await page.getByRole("link", { name: "Verify with MFA to issue an agreement" }).click();
  await enrollLocalAuthenticator(page);
  await expect(page).toHaveURL(setupPath);
  const setup = readSetup();
  expect(setup).toMatchObject({ status: "lease_preparation", setupId: review.setupId, setupRevision: review.setupRevision,
    agreements: 0, signingJobs: 0 });

  const issueReviewed = async (source: Source, bytes: Buffer) => {
    await expect(page.getByText("Required renter signatures", { exact: true })).toBeVisible();
    const options = page.getByRole("combobox", { name: "Agreement PDF version" });
    const authority = page.getByRole("checkbox", { name: /I have authority to sign/ });
    const terms = page.getByRole("checkbox", { name: /The lease terms above match this PDF/ });
    await expect(options).toHaveValue("");
    await expect(issue).toBeDisabled();
    await options.selectOption(source.versionId);
    await verifySelectedPdf(page, source, bytes, api);
    await expect(authority).not.toBeChecked();
    await expect(terms).not.toBeChecked();
    await authority.check();
    await terms.check();
    await issue.click();
    await expect(page).toHaveURL(/\/app\/agreements\/[0-9a-f-]{36}$/);
    await expect(page.getByText(/0 of 3 signed/)).toBeVisible();
    return new URL(page.url()).pathname.split("/").at(-1)!;
  };

  const originalId = await issueReviewed(review.sources[0], pdfs[0]);
  await expect(page.getByRole("heading", { name: "Sign as landlord", exact: true })).toBeVisible();
  await page.getByLabel("Full legal name", { exact: true }).fill("Synthetic Signing Owner");
  await page.getByLabel("I have read this version of the agreement PDF.").check();
  await page.getByLabel(/I consent to the use of electronic records/).check();
  await page.getByLabel(/I intend my electronic signature to bind me/).check();
  await page.getByRole("button", { name: "Sign agreement", exact: true }).click();
  await expect(page.getByText(/1 of 3 signed/)).toBeVisible();
  const partial = inspect(originalId);
  expect(partial).toMatchObject({ status: "open", applicationId: review.applicationId, setupId: review.setupId,
    setupRevision: review.setupRevision, sourceVersionId: review.sources[0].versionId, sourceSha256: review.sources[0].sha,
    evidenceSha256: null, issueAudits: 1, issueEvents: 1, filings: 0, tenancies: 0, deliveries: setup.deliveries });
  expect(partial.signatures).toHaveLength(1);
  expect(partial.invitations).toHaveLength(2);

  // The fixture clock crosses only this partial envelope's synthetic deadline.
  expect(fixture<number>("expire-review", [originalId])).toBe(2);
  await page.reload();
  await expect(page.getByText("Expired · 1 of 3 signed", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign agreement", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Resend signing invitation/ })).toHaveCount(0);
  const expired = inspect(originalId);
  expect(expired).toEqual({ ...partial, status: "expired", expiredClaimDenials: [true, true] });
  const recover = page.getByRole("link", { name: "Return to application signing", exact: true });
  await expect(recover).toHaveAttribute("href", setupPath);
  await recover.click();
  await expect(page).toHaveURL(setupPath);

  const replacementId = await issueReviewed(review.sources[1], pdfs[1]);
  expect(replacementId).not.toBe(originalId);
  const replacement = inspect(replacementId);
  expect(replacement).toMatchObject({ status: "open", applicationId: review.applicationId, setupId: review.setupId,
    setupRevision: review.setupRevision, sourceVersionId: review.sources[1].versionId, sourceSha256: review.sources[1].sha,
    evidenceSha256: null, issueAudits: 1, issueEvents: 1, signatures: [], filings: 0, tenancies: 0, deliveries: partial.deliveries });
  expect(replacement.invitations).toHaveLength(2);
  expect(new Set(partial.invitations.map((invite) => invite.recipientDigest)).size).toBe(2);
  expect(replacement.invitations.map((invite) => invite.recipientDigest)).toEqual(partial.invitations.map((invite) => invite.recipientDigest));
  for (const key of ["slotId", "jobId", "credentialDigest"] as const) {
    expect(new Set([...partial.invitations, ...replacement.invitations].map((invite) => invite[key])).size).toBe(4);
  }
  for (const invite of [...partial.invitations, ...replacement.invitations]) {
    expect(invite).toMatchObject({ status: "queued", claimedBy: null });
  }
  expect(inspect(originalId)).toEqual(expired);
  expect(readSetup()).toMatchObject({ status: setup.status, setupId: review.setupId, setupRevision: review.setupRevision,
    agreements: 2, signingJobs: 4, deliveries: setup.deliveries });
  await page.goto(`/app/agreements/${originalId}`);
  await expect(page.getByText("Expired · 1 of 3 signed", { exact: true })).toBeVisible();

  await testInfo.attach("expired partial signature and exact replacement", { contentType: "application/json",
    body: JSON.stringify({ originalId, replacementId, setupId: review.setupId, applicationId: review.applicationId,
      originalsAndSignaturesPreserved: true, replacementSignatures: 0, expiredClaimDenials: expired.expiredClaimDenials,
      originalSha256: partial.sourceSha256, replacementSha256: replacement.sourceSha256, invitationSlots: [2, 2],
      issueAudits: [partial.issueAudits, replacement.issueAudits], issueEvents: [partial.issueEvents, replacement.issueEvents] }, null, 2) });
});
