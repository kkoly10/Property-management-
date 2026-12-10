import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

type Source = { documentId: string; versionId: string; sha: string };
type Review = { applicationId: string; unitId: string; setupId: string; setupRevision: number; sources: [Source, Source];
  ownerEmail: string; unrelatedEmail: string; password: string };
type Readback = { status: string; applicationVersion: number; setupId: string; setupRevision: number; agreements: number; signingJobs: number };

function fixture<T>(command: "seed-review" | "inspect-review", args: string[], input?: string): T {
  return JSON.parse(execFileSync(process.execPath, ["scripts/seed-joint-agreement-browser-fixture.mjs", command, ...args], {
    encoding: "utf8", timeout: 45_000, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], input,
  })) as T;
}

const fileUrl = (source: Source) => `/api/v1/documents/${source.documentId}/download?versionId=${source.versionId}`;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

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
  const openSelectedPdf = async (source: Source, bytes: Buffer) => {
    await expect(download).toHaveAttribute("href", fileUrl(source));
    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    expect(new URL(file.url()).origin).toBe(api);
    const downloaded = await readFile(await file.path());
    expect(downloaded).toEqual(bytes);
    expect(digest(downloaded)).toBe(source.sha);
  };
  const days = page.getByRole("spinbutton", { name: "Days to sign" });
  const authority = page.getByRole("checkbox", { name: /I have authority to sign/ });
  const terms = page.getByRole("checkbox", { name: /The lease terms above match this PDF/ });
  await days.fill("9");
  await options.selectOption(first.versionId);
  await openSelectedPdf(first, pdfs[0]);
  await authority.check();
  await terms.check();
  await options.selectOption(alternate.versionId);
  await expect(authority).not.toBeChecked();
  await expect(terms).not.toBeChecked();
  await expect(days).toHaveValue("9");
  await openSelectedPdf(alternate, pdfs[1]);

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
