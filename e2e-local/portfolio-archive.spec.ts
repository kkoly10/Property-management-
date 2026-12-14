import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { strFromU8, unzipSync } from "fflate";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";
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

  await test.step("retry the exact archive after either scoped read fails", async () => {
    const { manifest, generated } = downloaded;
    const archiveFilename = `crecy-portfolio-${manifest.exportId}.zip`;
    const exactPath = `${readinessPath}?archiveFilename=${archiveFilename}#archive-review`;
    const countReviews = () => read<number>(`select to_json(count(*)) from private.workspace_archive_reviews where organization_id=${org};`);
    const expectedExports = countExportEvents();
    const expectedReviews = countReviews();
    await page.goto(exactPath);
    const archiveSelect = page.getByRole("combobox", { name: "Archive", exact: true });
    await expect(archiveSelect).toHaveValue(generated.generationId);

    type FunctionGrant = { grantee: string; grantor: string; privilege: string; grantable: boolean };
    const faults = [
      { signature: "public.get_workspace_archive_review(uuid)", notice: "Archive review is temporarily unavailable" },
      { signature: "public.get_workspace_archive_review_candidate(uuid,uuid)", notice: "Archive lookup unavailable" },
    ];
    for (const { signature, notice } of faults) {
      const access = () => read<{ owner: string; canExecute: boolean; grants: FunctionGrant[] }>(`
        select jsonb_build_object('owner', pg_get_userbyid(p.proowner),
          'canExecute', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
          'grants', coalesce((select jsonb_agg(jsonb_build_object(
            'grantee', case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
            'grantor', pg_get_userbyid(a.grantor), 'privilege', a.privilege_type, 'grantable', a.is_grantable)
            order by a.grantee, a.grantor, a.privilege_type, a.is_grantable)
            from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a), '[]'::jsonb))
        from pg_proc p where p.oid=${quote(signature)}::regprocedure;
      `);
      const original = access();
      const direct = (grant: FunctionGrant) => grant.grantee === "authenticated" && grant.privilege === "EXECUTE";
      const held = original.grants.filter(direct);
      expect(original.canExecute).toBe(true);
      expect(held).toHaveLength(1);
      expect(held[0].grantor).toBe(original.owner);
      const ownerRole = `"${original.owner.replaceAll('"', '""')}"`;
      const changeAccess = (statement: string) => read<number>(`begin; set local role ${ownerRole}; ${statement}; commit; select 1;`);
      const retry = page.getByRole("button", { name: "Try archive review again", exact: true });
      try {
        changeAccess(`revoke execute on function ${signature} from authenticated restrict`);
        expect(access()).toEqual({ ...original, canExecute: false, grants: original.grants.filter(grant => !direct(grant)) });
        await page.reload();
        await expect(page.getByText(notice, { exact: true })).toBeVisible();
        await expect(page.getByText("Pending owner approvals", { exact: true })).toBeVisible();
        await expect(retry).toBeVisible();
        await expect(archiveSelect).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Record archive review" })).toHaveCount(0);
      } finally {
        changeAccess(`grant execute on function ${signature} to authenticated${held[0].grantable ? " with grant option" : ""}`);
        expect(access()).toEqual(original);
      }

      const reload = page.waitForRequest(request => {
        const url = new URL(request.url());
        return request.isNavigationRequest() && request.method() === "GET" && url.pathname === readinessPath
          && url.searchParams.get("archiveFilename") === archiveFilename;
      });
      await retry.press("Enter");
      await reload;
      await expect(page).toHaveURL(url => url.pathname === readinessPath && url.searchParams.get("archiveFilename") === archiveFilename
        && url.hash === "#archive-review");
      await expect(archiveSelect).toHaveValue(generated.generationId);
      await expect(page.getByText(notice, { exact: true })).toHaveCount(0);
      expect(countExportEvents()).toBe(expectedExports);
      expect(countReviews()).toBe(expectedReviews);
    }
    await testInfo.attach("archive overview and lookup recovery", {
      contentType: "application/json",
      body: JSON.stringify({ archiveFilename, generationAuditId: generated.generationId, overviewRecovered: true,
        exactLookupRecovered: true, originalGrantsRestored: true, exportEventsAdded: 0, archiveReviewsAdded: 0 }),
    });
    await page.goto(readinessPath);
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
    const filename = `crecy-portfolio-${manifest.exportId}.zip`;
    await page.getByLabel("Archive filename").fill("unrelated.zip");
    await page.getByRole("button", { name: "Find archive" }).click();
    await expect(page.getByText("Enter the full filename of your portfolio archive ZIP.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Record archive review" })).toHaveCount(0);
    await page.getByLabel("Archive filename").fill(filename);
    await page.getByRole("button", { name: "Find archive" }).click();
    await expect(page.getByLabel("Archive", { exact: true })).toHaveValue(generated.generationId);
    expect(countExportEvents()).toBe(2);
    const altered = `${manifestSha256[0] === "0" ? "1" : "0"}${manifestSha256.slice(1)}`;
    await submitReview(altered);
    await expect(page.getByText("The checksum differs from the selected archive.", { exact: false })).toBeVisible();
    await expect(page).toHaveURL((url) => url.searchParams.get("archiveFilename") === filename);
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
    const savedPath = `${historyPath}/${receipt.reviewId}`;
    const saved = read<{ caseId: string; checkedAt: string }>(`select jsonb_build_object('caseId',c.case_id,'checkedAt',c.readiness->>'checkedAt')
      from private.workspace_archive_reviews r join private.organization_closure_actions c
      on c.organization_id=r.organization_id and c.case_id=r.case_id and c.case_version=r.case_version
      where r.organization_id=${org} and r.id=${quote(receipt.reviewId)};`);
    const openSavedReadiness = page.getByRole("link", { name: "View saved readiness for this archive", exact: true });
    await expect(openSavedReadiness).toHaveAttribute("href", savedPath);
    await openSavedReadiness.click();
    await expect(page).toHaveURL(savedPath);
    await expect(page.getByRole("heading", { name: "Saved readiness for this archive", exact: true })).toBeVisible();
    await expect(page.getByText(`Readiness version ${receipt.caseVersion} · Intake pause version ${receipt.version}`, { exact: true })).toBeVisible();
    await expect(page.getByText(`Closure case ${saved.caseId}`, { exact: true })).toBeVisible();
    await expect(page.locator("main time")).toHaveAttribute("datetime", saved.checkedAt);
    await expect(page.getByText(manifestSha256, { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Back to archive history", exact: true }).click();
    await expect(page).toHaveURL(historyPath);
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

    await page.getByRole("button", { name: "Record current readiness", exact: true }).click();
    const savedReceipt = page.getByText("Saved readiness receipt", { exact: true });
    await expect(savedReceipt.locator("..")).toContainText(new RegExp(`Version ${receipt.caseVersion + 1}`));
    const sameArchive = page.getByText(`crecy-portfolio-${receipt.exportId}.zip`, { exact: true }).locator("..");
    await sameArchive.getByRole("link", { name: "View saved readiness for this archive", exact: true }).click();
    await expect(page).toHaveURL(savedPath);
    await expect(page.getByText(`Readiness version ${receipt.caseVersion} · Intake pause version ${receipt.version}`, { exact: true })).toBeVisible();
    await expect(page.locator("main time")).toHaveAttribute("datetime", saved.checkedAt);
    expect(archiveReviews()).toBe(1);
    expect(countExportEvents()).toBe(2);
    await page.getByRole("link", { name: "Back to archive history", exact: true }).click();
    await expect(page).toHaveURL(historyPath);

    await writeFile(testInfo.outputPath("portfolio-archive-receipt.json"), JSON.stringify({ exportId: manifest.exportId,
      snapshotSha256, manifestSha256, recordCount, originalCount: 1, receiptVerified: true, archiveReviewId: receipt.reviewId,
      historicalAfterResume: true, exactArchiveFilenameLookup: true, exactSavedReadinessReopened: true, savedReadiness: saved }) + "\n");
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
    await page.reload();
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
      // The local Auth build enforces unique factor challenge timestamps across accounts.
      for (const visit of [coOwnerPage, outsidePage]) {
        await visit.getByRole("link", { name: "Continue to security check" }).click();
        await enrollLocalAuthenticator(visit);
        await expect(visit).toHaveURL(historyPath);
      }
      await expectArchiveHistory(coOwnerPage, [coOwnerReceipt]);
      await expect(outsidePage.getByText("No saved archive reviews.", { exact: true })).toBeVisible();
      await Promise.all([coOwnerPage, outsidePage].map(async (visit) => {
        await visit.goto(`${historyPath}?before=${ordered[24].reviewId}`);
        await expect(visit.getByText("This page is unavailable", { exact: true })).toBeVisible();
        await expect(visit.getByText(reviewed.manifestSha256, { exact: true })).toHaveCount(0);
        const blocked = await visit.goto(`${historyPath}/${reviewed.reviewId}`);
        expect(blocked?.status()).toBe(404);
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

test("a former resident reopens their verified privacy receipt and account export while workspace intake is paused", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(origin);
  const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const read = <T>(sql: string) => nativeSql<T>(api, sql);
  expect(read<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const service = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const password = `privacy-history-${randomUUID()}`;
  async function identity(label: string) {
    const email = `archive-privacy-${label}-${nonce}@example.invalid`;
    const result = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (result.error || !result.data.user?.email_confirmed_at) throw new Error("Could not create the disposable privacy identity.");
    return { id: result.data.user.id, email };
  }
  const [owner, former, neighbor] = await Promise.all([identity("owner"), identity("former"), identity("neighbor")]);
  const workspaceName = `Synthetic historical privacy ${nonce}`;
  const { organizationId } = read<{ organizationId: string }>(`set role service_role; select public.create_organization_as_actor(
    ${quote(owner.id)},${quote(workspaceName)},${quote(`privacy-history-${nonce}`)},'property_manager','US','en-US','UTC',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())});`);
  const org = quote(organizationId);
  const [personId, neighborPersonId, propertyId, unitId, documentId] = Array.from({ length: 5 }, randomUUID);
  const holdMarker = `private-fixture-hold-${nonce}`;
  const documentTitle = `Retained delivery ${nonce}`;
  const readOrganization = () => read<{ status: string; allowsNewWork: boolean }>(`select jsonb_build_object('status',o.status,
    'allowsNewWork',w.allows_new_work) from public.organizations o join private.workspace_work_admission w on w.organization_id=o.id where o.id=${org};`);
  const ownerCommand = <T,>(call: string) => read<T>(`begin; set local role authenticated;
    set local request.jwt.claims=${quote(JSON.stringify({ sub: owner.id, aal: "aal2", role: "authenticated" }))};
    select public.${call}; commit;`);
  const { accountingBookId, operatingEntityId } = ownerCommand<{ accountingBookId: string; operatingEntityId: string }>(
    `create_operating_entity_and_book(${org},'Archive fixture company','Archive fixture','US','company','USD','Archive fixture book',${quote(randomUUID())})`);
  const book = quote(accountingBookId);
  const property = quote(propertyId);
  const unit = quote(unitId);
  read(`begin;
    insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,country_code,address_line1,time_zone)
      values(${property},${org},${quote(operatingEntityId)},${book},(select id from public.country_profiles where code='US_NATIONAL'),
        'Retained fixture property','single_family','US','Synthetic archive address','UTC');
    insert into public.units(id,organization_id,property_id,unit_code) values(${unit},${org},${property},'A1');
    insert into public.people(id,organization_id,first_name,last_name)
      values(${quote(personId)},${org},'Synthetic','Former resident'),(${quote(neighborPersonId)},${org},'Synthetic','Successor resident');
    insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
      values(${quote(former.id)},${org},'resident_person',${quote(personId)},'active'),
        (${quote(neighbor.id)},${org},'resident_person',${quote(neighborPersonId)},'active');
    commit;`);
  const seedClosedEpisode = (person: string, label: string, from: number, to: number) => {
    const [household, lease, account] = Array.from({ length: 3 }, () => quote(randomUUID()));
    const tenancyId = randomUUID();
    read(`begin;
      insert into public.households(id,organization_id,display_name) values(${household},${org},${quote(label)});
      insert into public.household_members(organization_id,household_id,person_id,starts_on)
        values(${org},${household},${quote(person)},current_date+(${from}));
      insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code)
        values(${account},${org},${book},${account},'USD');
      insert into public.leases(id,organization_id,property_id,unit_id,household_id,country_profile_id,start_date,end_date,rent_amount_minor,currency_code,status)
        values(${lease},${org},${property},${unit},${household},(select country_profile_id from public.properties where id=${property}),
          current_date+(${from}),current_date+(${to}),100,'USD','expired');
      insert into public.tenancies(id,organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,possession_end,status)
        values(${quote(tenancyId)},${org},${property},${unit},${household},${lease},${account},current_date+(${from}),current_date+(${to}),'closed');
      commit;`);
    return tenancyId;
  };
  // The later resident retains a relationship to their own episode after both tenancies end.
  const formerTenancy = seedClosedEpisode(personId, "Former fixture household", -90, -61);
  const successorTenancy = seedClosedEpisode(neighborPersonId, "Successor fixture household", -60, -1);
  read(`insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,created_by)
    values(${quote(documentId)},${org},${property},${unit},${quote(formerTenancy)},'policy',${quote(documentTitle)},${quote(owner.id)});`);
  const pdfs = [
    { id: randomUUID(), filename: "addressed-original.pdf", bytes: syntheticPdf("Exact addressed fixture original") },
    { id: randomUUID(), filename: "undelivered-revision.pdf", bytes: syntheticPdf("Private undelivered fixture revision") },
  ];
  const [original, revision] = pdfs;
  for (const [index, file] of pdfs.entries()) {
    const storagePath = `organizations/${organizationId}/tenancy/${formerTenancy}/${file.id}/${file.filename}`;
    const upload = await service.storage.from("private-documents").upload(storagePath, file.bytes, { contentType: "application/pdf", upsert: false });
    expect(upload.error).toBeNull();
    read(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,uploaded_by,upload_status,supersedes_version_id)
      values(${quote(file.id)},${org},${quote(documentId)},${index + 1},'private-documents',${quote(storagePath)},'application/pdf',
        ${file.bytes.length},${quote(hash(file.bytes))},${quote(file.filename)},${quote(owner.id)},'clean',${index ? quote(original.id) : "null"});`);
  }
  const { documentDeliveryId: deliveryId } = ownerCommand<{ documentDeliveryId: string }>(`deliver_document_with_purpose(
    ${org},${quote(original.id)},'resident_person',${quote(personId)},'portal',null,${quote(randomUUID())},false)`);
  const retainedDelivery = () => read(`select jsonb_build_object(
    'delivery',(select to_jsonb(d) from public.document_deliveries d where d.organization_id=${org} and d.id=${quote(deliveryId)}),
    'versions',(select jsonb_agg(to_jsonb(v) order by v.version_number) from public.document_versions v where v.organization_id=${org} and v.document_id=${quote(documentId)}),
    'acknowledgements',(select count(*) from public.document_acknowledgements a where a.organization_id=${org} and a.document_delivery_id=${quote(deliveryId)}),
    'audit',(select count(*) from audit.audit_events e where e.organization_id=${org} and e.resource_id=${quote(deliveryId)}),
    'outbox',(select count(*) from private.outbox_events e where e.organization_id=${org} and e.aggregate_id=${quote(deliveryId)}));`);
  const deliveryBefore = retainedDelivery();
  expect(deliveryBefore).toMatchObject({
    delivery: { organization_id: organizationId, recipient_user_id: former.id, document_version_id: original.id,
      status: "delivered", delivery_channel: "portal" },
    versions: [{ id: original.id, upload_status: "clean" }, { id: revision.id, upload_status: "clean" }],
    acknowledgements: 0, audit: 1, outbox: 1,
  });
  const otherCase = read<{ privacyRequestId: string }>(`begin; set local role authenticated;
    set local request.jwt.claims=${quote(JSON.stringify({ sub: neighbor.id, aal: "aal2", role: "authenticated" }))};
    select public.submit_privacy_request(null,'export',null,${quote(randomUUID())}); commit;`);
  const effects = () => read<Record<string, number>>(`select jsonb_build_object(
    'documents',(select count(*) from public.documents where organization_id=${org}),
    'documentVersions',(select count(*) from public.document_versions where organization_id=${org}),
    'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
    'invitations',(select count(*) from public.invitations where organization_id=${org}),
    'notificationJobs',(select count(*) from private.notification_jobs where organization_id=${org}),
    'stripeConnections',(select count(*) from public.provider_connections),
    'paymentWebhooks',(select count(*) from private.provider_webhook_events),
    'billingWebhooks',(select count(*) from private.platform_billing_events),
    'mailEvents',(select count(*) from private.resend_notification_events),
    'notificationDeliveries',(select count(*) from private.notification_deliveries));`);
  const before = effects();
  const privacyPath = "/settings/privacy";
  const historyPath = `${privacyPath}?view=personal`;
  const privacyApi = "/api/v1/privacy/requests";
  const receiptPath = (id: string) => `${privacyPath}/${id}`;
  const accountFile = (id: string) => `${privacyApi}/${id}/account-export`;
  const residentContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const lowContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const neighborContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const resident = await residentContext.newPage();
    const low = await lowContext.newPage();
    const successor = await neighborContext.newPage();
    const allowed = new Set([baseURL, new URL(api).origin]);
    for (const actorPage of [page, resident, low, successor]) {
      await actorPage.route("**/*", (route) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    }
    const controller = resident.getByLabel("Who should review this?");
    const submit = async (type: "access" | "export", controllerId: string) => {
      await controller.selectOption(controllerId);
      await resident.getByLabel("Request type", { exact: true }).selectOption(type);
      const pending = resident.waitForResponse((response) => new URL(response.url()).pathname === privacyApi
        && response.request().method() === "POST");
      await resident.getByRole("button", { name: "Submit request", exact: true }).click();
      const response = await pending;
      expect(response.status()).toBe(201);
      return { receipt: await response.json() as { privacyRequestId: string; status: string; controllerRole: string },
        key: response.request().headers()["idempotency-key"], input: response.request().postDataJSON() };
    };
    const previous = await test.step("the resident submits and verifies an operator request while their relationship is active", async () => {
      await signIn(resident, former.email, password, privacyPath);
      await expect(resident.getByRole("heading", { name: "Your information requests" })).toBeVisible();
      const first = await submit("access", organizationId);
      expect(first.receipt).toMatchObject({ status: "identity_verification", controllerRole: "operator" });
      await resident.getByRole("link", { name: "Verify identity", exact: true }).click();
      await enrollLocalAuthenticator(resident);
      const verified = resident.waitForResponse((response) => new URL(response.url()).pathname === `${privacyApi}/${first.receipt.privacyRequestId}/verify`
        && response.request().method() === "POST");
      await resident.getByRole("button", { name: "Verify identity", exact: true }).click();
      expect((await verified).status()).toBe(200);
      await expect(resident.getByRole("link", { name: "View receipt", exact: true })).toHaveAttribute("href", receiptPath(first.receipt.privacyRequestId));
      return first;
    });
    const previousId = previous.receipt.privacyRequestId;
    // The fixture models an independently retained hold and an ended relationship. No delete job is created or run.
    const holdId = read<string>(`update private.privacy_request_jobs set status='blocked_by_hold',result=jsonb_build_object('fixtureMarker',${quote(holdMarker)})
      where privacy_request_id=${quote(previousId)} and job_type='discover' returning to_json(id);`);
    read(`update public.user_relationships set status='revoked' where user_id=${quote(former.id)} and relationship_id=${quote(personId)};`);
    const retained = () => read<{ request: unknown; hold: unknown; relationship: string }>(`select jsonb_build_object(
      'request',(select to_jsonb(r) from public.privacy_requests r where r.id=${quote(previousId)}),
      'hold',(select to_jsonb(j) from private.privacy_request_jobs j where j.id=${quote(holdId)}),
      'relationship',(select status from public.user_relationships where user_id=${quote(former.id)} and relationship_id=${quote(personId)}));`);
    const retainedBefore = retained();
    expect(retainedBefore).toMatchObject({ relationship: "revoked", request: { organization_id: organizationId,
      status: "operator_action_required", identity_verification_status: "verified" },
      hold: { status: "blocked_by_hold", result: { fixtureMarker: holdMarker } } });

    await test.step("the verified owner pauses intake while the exact hold remains on their readiness list", async () => {
      await signIn(page, owner.email, password, readinessPath);
      await page.getByRole("link", { name: "Continue to security check", exact: true }).click();
      await enrollLocalAuthenticator(page);
      await page.getByRole("button", { name: "Request closure review" }).click();
      await page.getByRole("button", { name: "Record current readiness" }).click();
      await page.getByLabel("I checked for external occupancy, rent and signing responsibilities.").check();
      await page.getByRole("button", { name: "Pause workspace intake" }).click();
      await expect(page.getByRole("heading", { name: "Workspace intake is paused" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Privacy cases with a recorded hold", exact: true }).locator("xpath=../following-sibling::dd")).toHaveText("1");
      expect(readOrganization()).toEqual({ status: "closing", allowsNewWork: false });
    });

    const historicalDelivery = await test.step("the former recipient can reopen only the addressed version while intake is paused", async () => {
      const documentPath = "/documents";
      const detail = `${documentPath}?delivery=${deliveryId}`;
      const download = `/api/v1/document-deliveries/${deliveryId}/download`;
      const versionDownload = (versionId: string) => `/api/v1/documents/${documentId}/download?versionId=${versionId}`;
      await resident.goto(detail);
      const card = resident.getByRole("heading", { name: documentTitle, exact: true }).locator("xpath=ancestor::article");
      await expect(card.getByText(/v1$/)).toBeVisible();
      await expect(card.getByRole("link", { name: "Download", exact: true })).toHaveAttribute("href", download);
      const prepared = await resident.request.get(download, { maxRedirects: 0 });
      expect(prepared.status()).toBe(303);
      expect(prepared.headers()["cache-control"]).toBe("private, no-store");
      const signed = new URL(prepared.headers().location!);
      expect(signed.origin).toBe(new URL(api).origin);
      const file = await resident.request.get(signed.href, { maxRedirects: 0 });
      expect(file.status()).toBe(200);
      expect(await file.body()).toEqual(original.bytes);
      expect((await resident.request.get(`${download}?version=${revision.id}`, { maxRedirects: 0 })).status()).toBe(409);
      expect((await resident.request.get(versionDownload(revision.id), { maxRedirects: 0 })).status()).toBe(404);

      await signIn(successor, neighbor.email, password, documentPath);
      await successor.goto(detail);
      await expect(successor.getByText("Delivery unavailable", { exact: true })).toBeVisible();
      await expect(successor.getByRole("heading", { name: documentTitle, exact: true })).toHaveCount(0);
      await expect(successor.getByRole("link", { name: "Download", exact: true })).toHaveCount(0);
      expect((await successor.request.get(download, { maxRedirects: 0 })).status()).toBe(404);
      expect((await successor.request.get(versionDownload(original.id), { maxRedirects: 0 })).status()).toBe(404);

      const scope = read(`select jsonb_build_object('unitId',f.unit_id,'successorUnitId',s.unit_id,
        'formerTenancyId',f.id,'successorTenancyId',s.id,'formerTenancyStatus',f.status,'successorTenancyStatus',s.status,
        'formerRelationship',fr.status,'successorRelationship',sr.status)
        from public.tenancies f join public.tenancies s on s.organization_id=f.organization_id and s.id=${quote(successorTenancy)}
        join public.household_members fm on fm.organization_id=f.organization_id and fm.household_id=f.household_id
        join public.household_members sm on sm.organization_id=s.organization_id and sm.household_id=s.household_id
        join public.user_relationships fr on fr.organization_id=f.organization_id and fr.relationship_id=fm.person_id and fr.user_id=${quote(former.id)}
        join public.user_relationships sr on sr.organization_id=s.organization_id and sr.relationship_id=sm.person_id and sr.user_id=${quote(neighbor.id)}
        where f.organization_id=${org} and f.id=${quote(formerTenancy)};`);
      expect(scope).toEqual({ unitId, successorUnitId: unitId, formerTenancyId: formerTenancy,
        successorTenancyId: successorTenancy, formerTenancyStatus: "closed", successorTenancyStatus: "closed",
        formerRelationship: "revoked", successorRelationship: "active" });
      return { scope, deliveryId, originalVersionId: original.id, originalSha256: hash(original.bytes),
        deniedRevision: true, deniedSuccessor: true };
    });

    const personal = await test.step("the former resident reopens their verified receipt and downloads their own platform account data", async () => {
      await resident.goto(historyPath);
      await expect(controller.locator("option")).toHaveCount(1);
      await expect(controller).toHaveValue("platform");
      await resident.getByRole("link", { name: "View receipt", exact: true }).click();
      await expect(resident).toHaveURL(receiptPath(previousId));
      await expect(resident.getByText(previousId, { exact: true })).toBeVisible();
      await expect(resident.getByText(workspaceName, { exact: true })).toBeVisible();
      await expect(resident.getByRole("link", { name: "Download account data", exact: true })).toHaveCount(0);
      expect((await resident.request.get(accountFile(previousId))).status()).toBe(404);
      const replay = await resident.request.post(privacyApi, { headers: { "Idempotency-Key": previous.key }, data: previous.input });
      expect(replay.status()).toBe(201);
      expect(await replay.json()).toEqual(previous.receipt);
      const newOperator = await resident.request.post(privacyApi, { headers: { "Idempotency-Key": randomUUID() },
        data: { organizationId, requestType: "access", jurisdictionCode: null } });
      expect(newOperator.status()).toBe(403);
      await resident.getByRole("link", { name: "My privacy requests", exact: true }).click();
      const platform = (await submit("export", "platform")).receipt;
      expect(platform).toMatchObject({ status: "processing", controllerRole: "platform" });
      const downloadLink = resident.locator(`a[href="${receiptPath(platform.privacyRequestId)}"]`);
      await downloadLink.click();
      await expect(resident.getByText("Crecy platform privacy team", { exact: true })).toBeVisible();
      const download = resident.getByRole("link", { name: "Download account data", exact: true });
      await expect(download).toHaveAttribute("href", accountFile(platform.privacyRequestId));
      const response = await resident.request.get(accountFile(platform.privacyRequestId));
      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"]).toBe("private, no-store");
      const downloaded = resident.waitForEvent("download");
      await download.click();
      const file = await downloaded;
      expect(file.suggestedFilename()).toBe("crecy-account-export.json");
      const bytes = await readFile(await file.path());
      const account = JSON.parse(bytes.toString());
      expect(account).toMatchObject({ formatVersion: 1, scope: "crecy_platform_account",
        privacyRequestId: platform.privacyRequestId, account: { email: former.email }, platformConsentLimit: 500,
        notificationPreferences: expect.any(Array), platformConsents: expect.any(Array) });
      expect(Object.keys(account).sort()).toEqual([
        "account", "formatVersion", "generatedAt", "notificationPreferences", "platformConsentLimit",
        "platformConsents", "privacyRequestId", "scope",
      ]);
      for (const privateValue of [neighbor.email, otherCase.privacyRequestId, organizationId, previousId, holdMarker]) {
        expect(bytes.toString()).not.toContain(privateValue);
      }
      expect((await resident.request.get(accountFile(otherCase.privacyRequestId))).status()).toBe(404);
      expect((await page.request.get(accountFile(platform.privacyRequestId))).status()).toBe(404);
      await signIn(low, former.email, password, receiptPath(platform.privacyRequestId));
      await expect(low.getByText("Verify your identity to open the receipt")).toBeVisible();
      const denied = await low.request.get(accountFile(platform.privacyRequestId));
      expect(denied.status()).toBe(403);
      expect(await denied.json()).toEqual({ error: "Verify with your authenticator before downloading account data." });
      return { platformId: platform.privacyRequestId, sha256: hash(bytes) };
    });

    const archive = await test.step("the paused workspace archive keeps only its scoped records and does not reveal the privacy hold payload", async () => {
      await page.getByRole("checkbox", { name: "Include scanned document originals" }).uncheck();
      const pending = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download portfolio export", exact: true }).click();
      const download = await pending;
      const entries = unzipSync(await readFile(await download.path()));
      const manifest = JSON.parse(strFromU8(entries["manifest.json"])) as Manifest;
      const recordsText = strFromU8(entries["records.json"]);
      const records = JSON.parse(recordsText) as { organizationId: string; datasets: Record<string, Record<string, unknown>[]> };
      const manifestSha256 = hash(entries["manifest.json"]);
      const recordsSha256 = hash(entries["records.json"]);
      expect(manifest).toMatchObject({ organizationId, records: { sha256: recordsSha256 }, originals: [] });
      expect(records.organizationId).toBe(organizationId);
      expect(Object.keys(records.datasets).some((key) => key.includes("privacy"))).toBe(false);
      // Audit identifiers are permitted. Job contents and platform-only requests are not in the workspace archive.
      expect(records.datasets.audit_history).toEqual(expect.arrayContaining([
        expect.objectContaining({ resource_id: previousId, action_code: "privacy_request.submitted" }),
      ]));
      for (const privateValue of [former.email, neighbor.email, personal.platformId, otherCase.privacyRequestId, holdMarker, holdId]) {
        expect(recordsText).not.toContain(privateValue);
      }
      expect(strFromU8(entries["SHA256SUMS.txt"])).toBe(`${manifestSha256}  manifest.json\n${recordsSha256}  records.json\n`);
      const generation = read<{ actor: string; manifestSha256: string }>(`select jsonb_build_object('actor',actor_user_id,'manifestSha256',after_data->>'manifestSha256')
        from audit.audit_events where organization_id=${org} and resource_id=${quote(manifest.exportId)} and action_code='portfolio_export.archive_generated';`);
      expect(generation).toEqual({ actor: owner.id, manifestSha256 });
      return { exportId: manifest.exportId, manifestSha256, recordsSha256 };
    });

    expect(retained()).toEqual(retainedBefore);
    expect(retainedDelivery()).toEqual(deliveryBefore);
    expect(read<number>(`select to_json(count(*)) from public.privacy_requests where requester_user_id=${quote(former.id)};`)).toBe(2);
    expect(readOrganization()).toEqual({ status: "closing", allowsNewWork: false });
    const after = effects();
    expect(after).toEqual(before);
    await testInfo.attach("former-privacy-archive-readback", { contentType: "application/json", body: JSON.stringify({
      organizationId, previousId, holdId, personal, archive, historicalDelivery, deniedPlatformSibling: true, deniedOwnerAccountExport: true, deniedLowAssurance: true,
      exactOperatorReplay: true, noFreshOperatorIntake: true, originalRequestAndHoldUnchanged: true, before, after,
    }, null, 2) });
  } finally {
    await Promise.all([residentContext.close(), lowContext.close(), neighborContext.close()]);
  }
});
