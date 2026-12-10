import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { strFromU8, unzipSync } from "fflate";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

const origin = "http://localhost:3253";
const readinessPath = "/settings/organization-closure";
const historyPath = readinessPath + "/archive-history";
const exportPath = "/api/v1/portfolio-export";
const filename = "synthetic-portfolio-source.csv";
const source = Buffer.from("Synthetic Property,Unit\nLocal Archive Sample,A1\n");
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function nativeSql<T>(api: string, sql: string) {
  const database = new URL(process.env.CRECY_PORTFOLIO_ARCHIVE_E2E_DB_URL ?? "postgresql://invalid.local/postgres");
  if (new URL(api).hostname !== "127.0.0.1" || new URL(api).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN
    || database.hostname !== "127.0.0.1" || database.pathname !== "/postgres") {
    throw new Error("Portfolio archive verification requires a disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("PG")) delete env[key];
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
    env, input: sql, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return JSON.parse(result.stdout.trim() || "null") as T;
}

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const value = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(value)) throw new Error("Invalid disposable factor.");
  const key = Buffer.alloc(Math.floor(value.length * 5 / 8));
  let bits = 0;
  let pending = 0;
  let position = 0;
  for (const character of value) {
    pending = (pending << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[position++] = pending >>> bits;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  return String((digest.readUInt32BE(digest[digest.length - 1] & 15) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

type Manifest = {
  formatVersion: number;
  exportId: string;
  organizationId: string;
  records: { file: string; sizeBytes: number; sha256: string; datasets: Record<string, number> };
  originals: { file: string; versionId: string; originalFilename: string; sizeBytes: number; sha256: string }[];
};

type ArchiveReviewContext = { caseId: string; caseVersion: number; intakeVersion: number };
type DisplayedArchive = { reviewId: string; exportId: string; manifestSha256: string };

async function expectArchiveHistory(page: Page, receipts: DisplayedArchive[]) {
  const filenames = receipts.map((receipt) => `crecy-portfolio-${receipt.exportId}.zip`);
  const list = page.getByRole("list").filter({ has: page.getByText(filenames[0], { exact: true }) });
  await expect(list.getByRole("listitem")).toHaveCount(receipts.length);
  await expect(list.locator("li > p:first-child")).toHaveText(filenames);
  await expect(list.locator("li .font-mono")).toHaveText(receipts.map((receipt) => receipt.manifestSha256));
}

test("an MFA owner reviews an exact archive for paused intake and retains the receipt after resume", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(origin);
  const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const read = <T>(sql: string) => nativeSql<T>(api, sql);
  expect(read<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const service = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const password = `archive-fixture-${randomUUID()}`;
  const createActor = async (label: string) => {
    const email = `${label}-${randomUUID().slice(0, 12)}@example.invalid`;
    const user = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (user.error || !user.data.user?.email_confirmed_at) throw new Error("Could not create the disposable owner.");
    const owner = user.data.user.id;
    return { owner, email };
  };
  const createWorkspace = async (label: string) => {
    const { owner, email } = await createActor(label);
    const { organizationId } = read<{ organizationId: string }>(`set role service_role;
      select public.create_organization_as_actor(${quote(owner)},'Synthetic portfolio archive',${quote(`${label}-${owner.slice(0, 12)}`)},
        'property_manager','US','en-US','UTC','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())});`);
    return { owner, email, organizationId };
  };

  const owner = await createWorkspace("archive-owner");
  const other = await createWorkspace("archive-other");
  const org = quote(owner.organizationId);
  const status = () => read<string>(`select to_json(status) from public.organizations where id=${org};`);
  const beforeStatus = status();
  const requestData = { organizationId: owner.organizationId, includeOriginals: true };
  const countExportEvents = () => read<number>(`select to_json(count(*)) from audit.audit_events where organization_id=${org}
    and action_code in ('portfolio_export.snapshot_prepared','portfolio_export.archive_generated');`);

  await test.step("deny the other workspace and low MFA before recording an export", async () => {
    const context = await browser.newContext({ baseURL });
    try {
      const outside = await context.newPage();
      await signIn(outside, other.email, password, "/app");
      const denied = await outside.request.post(exportPath, { data: requestData, headers: { Origin: origin } });
      expect(denied.status(), await denied.text()).toBe(409);
    } finally {
      await context.close();
    }
    await signIn(page, owner.email, password, readinessPath);
    const denied = await page.request.post(exportPath, { data: requestData, headers: { Origin: origin } });
    expect(denied.status(), await denied.text()).toBe(403);
    expect(await denied.json()).toEqual({ error: "Verify with your authenticator to export the portfolio." });
    expect(countExportEvents()).toBe(0);
  });

  const versionId = await test.step("verify a live authenticator and upload one private source", async () => {
    await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Continue to security check" }).click();
    await page.getByRole("button", { name: "Set up authenticator" }).click();
    await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
    const factor = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
    if (!factor) throw new Error("Disposable enrollment is unavailable.");
    await page.getByLabel("Six-digit code").fill(authenticatorCode(factor));
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === readinessPath);

    await page.goto("/app/documents");
    await page.getByLabel("Title").fill("Synthetic portfolio audit source");
    await page.getByLabel("Document type").selectOption("portfolio_import");
    await page.locator("#document-file").setInputFiles({ name: filename, mimeType: "text/csv", buffer: source });
    const pending = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/documents/finalize");
    await page.getByRole("button", { name: "Upload securely" }).click();
    const upload = await pending;
    expect(upload.status()).toBe(201);
    const { versionId } = await upload.json() as { versionId: string };
    await expect(page.getByText(/The document is quarantined/)).toBeVisible();
    const run = `portfolio-archive-${randomUUID()}`;
    const claimed = read<{ jobs: { documentScanJobId: string; documentVersionId: string }[] }>(
      `set role service_role; select public.claim_document_scan_jobs(1,${quote(run)});`);
    expect(claimed.jobs[0]?.documentVersionId).toBe(versionId);
    read(`set role service_role; select public.complete_document_scan_attempt(${quote(claimed.jobs[0].documentScanJobId)},
      ${quote(run)},'clean',${quote(hash(source))},'connected_fixture',${quote(randomUUID())});`);
    return versionId;
  });

  await test.step("record readiness and pause intake before preparing the archive", async () => {
    await page.goto(readinessPath);
    await page.getByRole("button", { name: "Request closure review" }).click();
    await page.getByRole("button", { name: "Record current readiness" }).click();
    await page.getByLabel("I checked for external occupancy, rent and signing responsibilities.").check();
    await page.getByRole("button", { name: "Pause workspace intake" }).click();
    await expect(page.getByRole("heading", { name: "Workspace intake is paused" })).toBeVisible();
    expect(status()).toBe("closing");
  });

  const downloaded = await test.step("download from owner settings and compare the exact manifest to the generation receipt", async () => {
    const button = page.getByRole("button", { name: "Download portfolio export" });
    await expect(button).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Include scanned document originals" })).toBeChecked();
    const responseEvent = page.waitForResponse(response => new URL(response.url()).pathname === exportPath);
    const downloadEvent = page.waitForEvent("download");
    await button.click();
    const response = await responseEvent;
    expect(response.status(), response.ok() ? undefined : await response.text()).toBe(200);
    expect((await response.allHeaders())["cache-control"]).toBe("private, no-store");
    const download = await downloadEvent;
    const entries = unzipSync(await readFile(await download.path()));
    const manifest = JSON.parse(strFromU8(entries["manifest.json"])) as Manifest;
    const snapshot = JSON.parse(strFromU8(entries["records.json"])) as { exportId: string; organizationId: string; datasets: Record<string, unknown[]> };
    const manifestSha256 = hash(entries["manifest.json"]);
    const snapshotSha256 = hash(entries["records.json"]);
    const datasetCounts = Object.fromEntries(Object.entries(snapshot.datasets).map(([dataset, rows]) => [dataset, rows.length]));
    const recordCount = Object.values(datasetCounts).reduce((total, count) => total + count, 0);
    const originalPath = `documents/${versionId}/${filename}`;

    expect(download.suggestedFilename()).toBe(`crecy-portfolio-${manifest.exportId}.zip`);
    expect(manifest).toMatchObject({ formatVersion: 1, organizationId: owner.organizationId,
      records: { file: "records.json", sizeBytes: entries["records.json"].byteLength, sha256: snapshotSha256, datasets: datasetCounts } });
    expect(snapshot).toMatchObject({ exportId: manifest.exportId, organizationId: owner.organizationId });
    expect(manifest.originals).toEqual([{ file: originalPath, versionId, originalFilename: filename, sizeBytes: source.length, sha256: hash(source) }]);
    expect(Buffer.from(entries[originalPath])).toEqual(source);
    expect(strFromU8(entries["SHA256SUMS.txt"])).toBe(`${manifestSha256}  manifest.json\n${snapshotSha256}  records.json\n${hash(source)}  ${originalPath}\n`);
    expect(strFromU8(entries["records.json"])).not.toContain(other.organizationId);
    expect(countExportEvents()).toBe(2);
    const generated = read<{ id: string; generationId: string; actor: string; metadata: unknown; archiveContext: ArchiveReviewContext }>(`
      select jsonb_build_object('id',p.id,'generationId',a.id,'actor',a.actor_user_id,'metadata',a.after_data,
        'archiveContext',p.after_data->'archiveReviewContext')
      from audit.audit_events a join audit.audit_events p on p.id=(a.after_data->>'snapshotAuditId')::uuid
        and p.action_code='portfolio_export.snapshot_prepared' and p.correlation_id=a.correlation_id
        and p.resource_id=a.resource_id and p.organization_id=a.organization_id and p.actor_user_id=a.actor_user_id
      where a.organization_id=${org} and a.resource_id=${quote(manifest.exportId)} and a.correlation_id=${quote(manifest.exportId)}
        and a.action_code='portfolio_export.archive_generated';`);
    expect(generated.actor).toBe(owner.owner);
    expect(generated.metadata).toEqual({ snapshotAuditId: generated.id, snapshotSha256, manifestSha256, recordCount, originalCount: 1 });
    expect(generated.archiveContext).toEqual({ caseId: expect.any(String), caseVersion: 2, intakeVersion: 1 });
    expect(strFromU8(entries["records.json"])).not.toContain("archiveReviewContext");
    expect(status()).toBe("closing");
    await expect(page.getByText("Your export is ready in browser downloads.")).toBeVisible();
    return { manifest, snapshotSha256, manifestSha256, recordCount, generated };
  });

  const reviewed = await test.step("deny a mismatched checksum and record the exact owner review", async () => {
    const { manifest, snapshotSha256, manifestSha256, recordCount, generated } = downloaded;
    const archiveReviews = () => read<number>(`select to_json(count(*)) from private.workspace_archive_reviews where organization_id=${org};`);
    const submitReview = async (checksum: string) => {
      const archiveSelect = page.getByLabel("Archive", { exact: true });
      await expect(archiveSelect.locator(`option[value="${generated.generationId}"]`)).toContainText(`crecy-portfolio-${manifest.exportId}.zip`);
      await archiveSelect.selectOption(generated.generationId);
      await page.getByLabel("Manifest SHA-256", { exact: true }).fill(checksum);
      await page.getByLabel("I reviewed this archive and checked its manifest checksum for the current closure review.").check();
      await page.getByRole("button", { name: "Record archive review" }).click();
    };

    await page.getByRole("button", { name: "Refresh archive list" }).click();
    await expect(page.getByRole("heading", { name: "Portfolio archive review" })).toBeVisible();
    const altered = `${manifestSha256[0] === "0" ? "1" : "0"}${manifestSha256.slice(1)}`;
    await submitReview(altered);
    await expect(page.getByText("The checksum differs from the selected archive.", { exact: false })).toBeVisible();
    expect(archiveReviews()).toBe(0);

    await submitReview(manifestSha256);
    await expect(page.getByText("Saved archive reviews", { exact: true })).toBeVisible();
    await expect(page.getByText(manifestSha256, { exact: true })).toBeVisible();
    await expect(page.getByText("Current pause and review", { exact: false })).toBeVisible();
    expect(archiveReviews()).toBe(1);
    const receipt = read<{ reviewId: string; exportId: string; snapshotAuditId: string; generationAuditId: string; actor: string;
      manifestSha256: string; version: number; caseVersion: number; activity: number }>(`select jsonb_build_object(
      'reviewId',r.id,'exportId',r.export_id,'snapshotAuditId',r.snapshot_audit_id,'generationAuditId',r.generation_audit_id,
      'actor',r.actor_user_id,'manifestSha256',r.manifest_sha256,'version',r.intake_version,'caseVersion',r.case_version,
      'activity',(select count(*) from audit.audit_events a where a.resource_id=r.id and a.action_code='workspace_archive.review_recorded'))
      from private.workspace_archive_reviews r where r.organization_id=${org};`);
    expect(receipt).toEqual({ reviewId: expect.any(String), exportId: manifest.exportId, snapshotAuditId: generated.id,
      generationAuditId: generated.generationId, actor: owner.owner, manifestSha256, version: 1, caseVersion: 2, activity: 1 });
    expect(status()).toBe("closing");

    await page.getByRole("link", { name: "View archive review history", exact: true }).click();
    await expect(page).toHaveURL(historyPath);
    await expectArchiveHistory(page, [receipt]);
    await expect(page.getByText("Current pause and review", { exact: false })).toBeVisible();
    expect(countExportEvents()).toBe(2);
    expect(archiveReviews()).toBe(1);
    await page.getByRole("link", { name: "Back to archive review", exact: true }).click();
    await page.getByRole("button", { name: "Refresh archive list" }).click();
    await expect(page).toHaveURL((url) => url.hash === "#archive-review");
    await page.getByLabel("I confirm that the workspace can accept new work.").check();
    await page.getByRole("button", { name: "Resume workspace intake" }).click();
    await expect(page.getByText(/Workspace status Trial/)).toBeVisible();
    await expect(page.getByText("Earlier pause or review", { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: "Record archive review" })).toHaveCount(0);
    expect(status()).toBe(beforeStatus);
    expect(archiveReviews()).toBe(1);

    await writeFile(testInfo.outputPath("portfolio-archive-receipt.json"), JSON.stringify({ exportId: manifest.exportId,
      snapshotSha256, manifestSha256, recordCount, originalCount: 1, receiptVerified: true, archiveReviewId: receipt.reviewId,
      historicalAfterResume: true }) + "\n");
    return receipt;
  });

  await test.step("page earlier receipts under the originating owner and keep the archive audits unchanged", async () => {
    const coOwner = await createActor("archive-history-co-owner");
    const context = downloaded.generated.archiveContext;
    const tiedTime = "2020-01-01T01:00:00+00:00";
    const makeEarlier = (actor: string) => {
      const [reviewId, exportId, snapshotAuditId, generationAuditId, operationId] = Array.from({ length: 5 }, () => randomUUID());
      return { reviewId, exportId, snapshotAuditId, generationAuditId, operationId, actor,
        manifestSha256: hash(Buffer.from(`synthetic earlier receipt for ${exportId}`)) };
    };
    const earlier = Array.from({ length: 27 }, () => makeEarlier(owner.owner)).sort((a, b) => b.reviewId.localeCompare(a.reviewId));
    const coOwnerReceipt = makeEarlier(coOwner.owner);
    const seeded = [...earlier, coOwnerReceipt];
    // Establish a tied historical page boundary with synthetic persisted receipts.
    // The recent record above is the one actually generated and reviewed through the ZIP flow.
    const audits = seeded.flatMap((item) => [[item.snapshotAuditId, "snapshot_prepared"], [item.generationAuditId, "archive_generated"]]
      .map(([id, code]) => `(${quote(id)},${org},${quote(item.actor)},'user',${quote("portfolio_export." + code)},'portfolio_export',
        ${quote(item.exportId)},${quote(item.exportId)},${quote(tiedTime)})`));
    const receipts = seeded.map((item) => `(${quote(item.reviewId)},${org},${quote(item.actor)},${quote(context.caseId)},
      ${context.caseVersion},${context.intakeVersion},${quote(item.generationAuditId)},${quote(item.snapshotAuditId)},${quote(item.exportId)},
      ${quote(item.manifestSha256)},${quote(item.operationId)},${quote(tiedTime)})`);
    read(`begin;
      insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values(${org},${quote(coOwner.owner)},'org_owner','active');
      insert into audit.audit_events(id,organization_id,actor_user_id,actor_type,action_code,resource_type,resource_id,correlation_id,occurred_at)
      values ${audits.join(",")};
      insert into private.workspace_archive_reviews(id,organization_id,actor_user_id,case_id,case_version,intake_version,generation_audit_id,
        snapshot_audit_id,export_id,manifest_sha256,operation_id,recorded_at) values ${receipts.join(",")};
      commit;`);
    const readback = () => read<{ originalReceipt: unknown; exportAuditIds: string[]; originalVersion: unknown; reviewCount: number }>(`
      begin read only;
      select jsonb_build_object(
        'originalReceipt',(select to_jsonb(r) from private.workspace_archive_reviews r where r.organization_id=${org} and r.id=${quote(reviewed.reviewId)}),
        'originalVersion',(select jsonb_build_object('id',v.id,'documentId',v.document_id,'sha256',v.sha256_hex,'sizeBytes',v.size_bytes,
          'status',v.upload_status) from public.document_versions v where v.organization_id=${org} and v.id=${quote(versionId)}),
        'exportAuditIds',(select jsonb_agg(a.id order by a.id) from audit.audit_events a where a.organization_id in (${org},${quote(other.organizationId)})
          and a.action_code in ('portfolio_export.snapshot_prepared','portfolio_export.archive_generated','workspace_archive.review_recorded')),
        'reviewCount',(select count(*) from private.workspace_archive_reviews r where r.organization_id=${org}));
      commit;`);
    const before = readback();
    expect(before.reviewCount).toBe(29);
    expect(before.exportAuditIds).toHaveLength(59);
    expect(before.originalReceipt).toMatchObject({ id: reviewed.reviewId, export_id: reviewed.exportId,
      generation_audit_id: reviewed.generationAuditId, snapshot_audit_id: reviewed.snapshotAuditId, manifest_sha256: reviewed.manifestSha256 });
    expect(before.originalVersion).toMatchObject({ id: versionId, sha256: hash(source), sizeBytes: source.length, status: "clean" });
    const ordered = [reviewed, ...earlier];
    await page.getByRole("link", { name: "View archive review history", exact: true }).click();
    await expect(page).toHaveURL(historyPath);
    await expectArchiveHistory(page, ordered.slice(0, 25));
    await expect(page.getByText("Current pause and review", { exact: false })).toHaveCount(0);
    const next = page.getByRole("link", { name: "Next page", exact: true });
    await expect(next).toHaveAttribute("href", `${historyPath}?before=${ordered[24].reviewId}`);
    await next.click();
    await expectArchiveHistory(page, ordered.slice(25));
    await expect(next).toHaveCount(0);
    await page.getByRole("link", { name: "First page", exact: true }).click();
    await expectArchiveHistory(page, ordered.slice(0, 25));

    await page.goto(`${historyPath}?before=invalid`);
    await expect(page.getByText("This page is unavailable", { exact: true })).toBeVisible();
    await expect(page.getByText(reviewed.manifestSha256, { exact: true })).toHaveCount(0);
    const recover = page.getByRole("link", { name: "First page", exact: true });
    await expect(recover).toHaveAttribute("href", historyPath);
    await recover.click();
    await expectArchiveHistory(page, ordered.slice(0, 25));

    const coOwnerSession = await browser.newContext({ baseURL });
    const outsideSession = await browser.newContext({ baseURL });
    try {
      const [coOwnerPage, outsidePage] = await Promise.all([coOwnerSession.newPage(), outsideSession.newPage()]);
      await Promise.all([
        signIn(coOwnerPage, coOwner.email, password, historyPath), signIn(outsidePage, other.email, password, historyPath),
      ]);
      await expect(coOwnerPage.getByRole("link", { name: "Continue to security check" })).toBeVisible();
      await expect(coOwnerPage.getByText(coOwnerReceipt.manifestSha256, { exact: true })).toHaveCount(0);
      await Promise.all([coOwnerPage, outsidePage].map(async (visit) => {
        await visit.getByRole("link", { name: "Continue to security check" }).click();
        await enrollLocalAuthenticator(visit);
        await expect(visit).toHaveURL(historyPath);
      }));
      await expectArchiveHistory(coOwnerPage, [coOwnerReceipt]);
      await expect(outsidePage.getByText("No saved archive reviews.", { exact: true })).toBeVisible();
      await Promise.all([coOwnerPage, outsidePage].map(async (visit) => {
        await visit.goto(`${historyPath}?before=${ordered[24].reviewId}`);
        await expect(visit.getByText("This page is unavailable", { exact: true })).toBeVisible();
        await expect(visit.getByText(reviewed.manifestSha256, { exact: true })).toHaveCount(0);
      }));
    } finally {
      await Promise.all([coOwnerSession.close(), outsideSession.close()]);
    }

    const after = readback();
    expect(after).toEqual(before);
    expect(status()).toBe(beforeStatus);
    await testInfo.attach("native archive history receipt and unchanged audit readback", {
      body: JSON.stringify({ browserPages: [25, 3], malformedCursorRecovered: true, seededHistoryReceipts: seeded.length, actualDownloads: 1,
        recentReviewId: reviewed.reviewId, earliestReviewId: earlier.at(-1)?.reviewId, before, after }, null, 2),
      contentType: "application/json",
    });
  });
});
