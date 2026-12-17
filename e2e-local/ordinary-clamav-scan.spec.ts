import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { syntheticPdf } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const cronPath = "/api/internal/cron/document-scans";
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

type UploadFixture = {
  title: string;
  filename: string;
  mime: string;
  bytes: Buffer;
  type: "owner_remittance_evidence" | "property_record";
};

async function uploadOrdinaryDocument(page: Page, organizationId: string, propertyId: string, file: UploadFixture) {
  await page.getByLabel("Document type").selectOption(file.type);
  await page.getByLabel("Location").selectOption(propertyId);
  await page.getByLabel("Title").fill(file.title);
  await page.locator("#document-file").setInputFiles({ name: file.filename, mimeType: file.mime, buffer: file.bytes });
  const grantPromise = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/upload-grants");
  const finalizePromise = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
  await page.getByRole("button", { name: "Upload securely" }).click();
  const [grant, final] = await Promise.all([grantPromise, finalizePromise]);
  expect(grant.status()).toBe(201);
  expect(grant.request().postDataJSON()).toEqual({
    organizationId, parent: { type: "property", id: propertyId }, documentType: file.type,
    title: file.title, originalFilename: file.filename, mimeType: file.mime, sizeBytes: file.bytes.length,
  });
  expect(final.status()).toBe(201);
  const expectedDigest = sha256(file.bytes);
  expect(final.request().postDataJSON().sha256Hex).toBe(expectedDigest);
  const { documentId, versionId } = await final.json();
  expect(documentId).toMatch(/^[a-f0-9-]{36}$/);
  expect(versionId).toMatch(/^[a-f0-9-]{36}$/);
  await expect(page.getByText(/The document is quarantined/)).toBeVisible();
  return { documentId: String(documentId), versionId: String(versionId), expectedDigest };
}

test("a real relay verdict releases only the exact authorized quarantined PDF", async ({ browser, request, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3200");
  const apiOrigin = process.env.CRECY_E2E_SUPABASE_ORIGIN!;
  const cronSecret = process.env.CRECY_CRON_E2E_SECRET!;
  expect(Boolean(cronSecret && cronSecret.length >= 32)).toBe(true);
  const { admin, successor, resident, primaryProperty, org, password, read } = await prepareLocalMaintenance();
  expect(read<number>("select to_json(count(*)) from private.document_scan_jobs;")).toBe(0);
  const providerEffects = () => read<Record<string, number>>(`select jsonb_build_object(
    'stripeConnections',(select count(*) from public.provider_connections),
    'paymentWebhooks',(select count(*) from private.provider_webhook_events),
    'billingWebhooks',(select count(*) from private.platform_billing_events),
    'mailEvents',(select count(*) from private.resend_notification_events),
    'notificationDeliveries',(select count(*) from private.notification_deliveries));`);
  const beforeEffects = providerEffects();
  expect(Object.values(beforeEffects)).toEqual([0, 0, 0, 0, 0]);

  const operatorContext = await browser.newContext({ baseURL });
  const otherPropertyContext = await browser.newContext({ baseURL });
  const residentContext = await browser.newContext({ baseURL });
  try {
    const operator = await operatorContext.newPage();
    const otherProperty = await otherPropertyContext.newPage();
    const residentPage = await residentContext.newPage();
    const listPath = "/app/documents";
    await signIn(operator, admin.email, password, listPath);
    await signIn(otherProperty, successor.email, password, listPath);
    await signIn(residentPage, resident.email, password, "/home");

    const title = "Ordinary scanner fixture";
    const { documentId, versionId, expectedDigest } = await uploadOrdinaryDocument(operator, org.slice(1, -1), primaryProperty, {
      title, filename: "ordinary-scanner-fixture.pdf", mime: "application/pdf",
      bytes: syntheticPdf(title), type: "owner_remittance_evidence",
    });

    const exactVersion = quote(versionId);
    const readJob = () => read<{
      jobId: string; jobStatus: string; uploadStatus: string; attempts: number;
      provider: string | null; reference: string | null; verdict: string | null; versionProvider: string | null;
      versionReference: string | null; digest: string; expectedDigest: string; scannedAt: string | null;
      sameStorageObject: boolean;
    }>(`select jsonb_build_object(
      'jobId',j.id,'jobStatus',j.status,'uploadStatus',v.upload_status,'attempts',j.attempts,
      'provider',j.provider_code,'reference',j.provider_reference,'verdict',j.verdict,
      'versionProvider',v.malware_scan_provider,'versionReference',v.malware_scan_reference,
      'digest',v.sha256_hex,'expectedDigest',j.expected_sha256_hex,'scannedAt',v.malware_scanned_at,
      'sameStorageObject',j.storage_bucket=v.storage_bucket and j.storage_path=v.storage_path)
      from private.document_scan_jobs j join public.document_versions v on v.id=j.document_version_id
      join public.documents d on d.id=v.document_id and d.organization_id=v.organization_id
      where v.id=${exactVersion} and v.organization_id=${org} and d.id=${quote(documentId)} and d.property_id=${quote(primaryProperty)};`);
    const events = () => read<{ audits: number; outbox: number; exactMatch: boolean }>(`select jsonb_build_object(
      'audits',(select count(*) from audit.audit_events a where a.organization_id=${org} and a.resource_id=${exactVersion} and a.action_code='document.scanned'),
      'outbox',(select count(*) from private.outbox_events o where o.organization_id=${org} and o.aggregate_id=${exactVersion} and o.event_type='document.scanned'),
      'exactMatch',exists(select 1 from audit.audit_events a join private.outbox_events o using (organization_id,correlation_id)
        where a.organization_id=${org} and a.resource_id=${exactVersion} and a.action_code='document.scanned'
          and a.after_data->>'verdict'='clean' and o.aggregate_id=${exactVersion} and o.event_type='document.scanned'
          and o.payload->>'verdict'='clean')); `);
    const download = `/api/v1/documents/${documentId}/download?versionId=${versionId}`;
    const queued = readJob();
    expect(queued).toMatchObject({
      jobStatus: "queued", uploadStatus: "quarantined", attempts: 0, digest: expectedDigest,
      expectedDigest, sameStorageObject: true, provider: null, verdict: null, scannedAt: null,
    });
    expect(events()).toEqual({ audits: 0, outbox: 0, exactMatch: false });
    for (const page of [operator, otherProperty, residentPage]) {
      expect((await page.request.get(download, { maxRedirects: 0 })).status()).toBe(404);
    }
    expect((await request.get(cronPath)).status()).toBe(401);
    expect(readJob()).toEqual(queued);

    const headers = { authorization: `Bearer ${cronSecret}` };
    const scan = await request.get(cronPath, { headers });
    expect(scan.status()).toBe(200);
    expect(await scan.json()).toMatchObject({ claimed: 1, cleaned: 1, rejected: 0, failed: 0, unsettled: 0 });
    const scanned = readJob();
    const reference = `clamav:${queued.jobId}`;
    expect(scanned).toMatchObject({
      jobId: queued.jobId, jobStatus: "succeeded", uploadStatus: "clean", attempts: 1, verdict: "clean",
      provider: "relay", reference, versionProvider: "relay", versionReference: reference,
      digest: expectedDigest, expectedDigest, sameStorageObject: true,
    });
    expect(Number.isFinite(Date.parse(scanned.scannedAt!))).toBe(true);
    expect(events()).toEqual({ audits: 1, outbox: 1, exactMatch: true });
    expect(read<number>("select coalesce((select status from private.runtime_heartbeats where job='document-scans'),0);")).toBe(200);

    const signed = await operator.request.get(download, { maxRedirects: 0 });
    expect(signed.status()).toBe(303);
    const signedUrl = new URL(signed.headers().location!);
    expect(signedUrl.origin).toBe(apiOrigin);
    expect(signedUrl.pathname).toContain("/storage/v1/object/sign/private-documents/");
    const content = await operator.request.get(signedUrl.href, { maxRedirects: 0 });
    expect(content.status()).toBe(200);
    expect(sha256(await content.body())).toBe(expectedDigest);
    for (const page of [otherProperty, residentPage]) {
      expect((await page.request.get(download, { maxRedirects: 0 })).status()).toBe(404);
    }
    expect((await request.get(download, { maxRedirects: 0 })).status()).toBe(401);

    const replay = await request.get(cronPath, { headers });
    expect(replay.status()).toBe(200);
    expect(await replay.json()).toMatchObject({ claimed: 0, cleaned: 0, rejected: 0, failed: 0, unsettled: 0 });
    expect(readJob()).toEqual(scanned);
    expect(events()).toEqual({ audits: 1, outbox: 1, exactMatch: true });
    expect(providerEffects()).toEqual(beforeEffects);

    await testInfo.attach("ordinary-clamav-scan-receipt", {
      contentType: "application/json",
      body: Buffer.from(JSON.stringify({
        documentId, versionId, jobId: scanned.jobId, provider: scanned.provider, reference, expectedDigest,
        checkedAt: scanned.scannedAt, exactAuthorizedDownload: true, unrelatedAccessDenied: true,
        preScanQuarantine: true, oneAttemptAndCorrelatedEffects: true, providerEffects: beforeEffects,
      })),
    });
  } finally {
    await Promise.all([operatorContext.close(), otherPropertyContext.close(), residentContext.close()]);
  }
});

// Stored ZipCrypto entry harmless-note.txt with the disposable password crecy-test-archive.
const benignEncryptedZip = Buffer.from(
  "UEsDBAoACQAAACA1jl18aXkNPgAAADIAAAARAAAAaGFybWxlc3Mtbm90ZS50eHS21kKHIXoUIj+vJz0vK5MYrzRV4DBAiJzufLhVC1gd"
  + "J0bnOrV4yJ/FPY+bxlcTmbn/osDEj119D5IuC6mFSFBLBwh8aXkNPgAAADIAAABQSwECHgMKAAkAAAAgNY5dfGl5DT4AAAAyAAAAEQ"
  + "AAAAAAAAAAAAAAgIEAAAAAaGFybWxlc3Mtbm90ZS50eHRQSwUGAAAAAAEAAQA/AAAAfQAAAAAA",
  "base64",
);
const executeOwnedControl = promisify(execFile);

type ScanState = {
  jobId: string; status: string; uploadStatus: string; attempts: number; workerRunId: string | null;
  expectedDigest: string; versionDigest: string; sameStorageObject: boolean; retryDelayMs: number | null;
  errorCode: string | null; verdict: string | null; provider: string | null; reference: string | null; scannedAt: string | null;
  auditEvents: number; outboxEvents: number; deadLetterAudits: number; exactSuccessPair: boolean; exactDeadLetter: boolean;
};

test("recovers a real scanner outage and contains an encrypted sibling", async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(180_000);
  expect(baseURL).toBe("http://127.0.0.1:3200");
  const control = process.env.CRECY_SCAN_E2E_ENGINE_CONTROL ?? "";
  if (!/^\/dev\/shm\/crecy-proof-encrypted-clamav\.[A-Za-z0-9]{6}\/engine-control$/.test(control)) {
    throw new Error("The engine control helper must come from the isolated ClamAV qualification runner.");
  }
  const helper = await lstat(control);
  if (!helper.isFile() || helper.uid !== process.getuid?.() || (helper.mode & 0o022)) {
    throw new Error("The isolated engine control helper is not owned by this runner.");
  }

  const { admin, primaryProperty, org, password, read } = await prepareLocalMaintenance();
  const apiOrigin = process.env.CRECY_E2E_SUPABASE_ORIGIN!;
  const cronSecret = process.env.CRECY_CRON_E2E_SECRET!;
  expect(Boolean(cronSecret && cronSecret.length >= 32)).toBe(true);
  const headers = { authorization: `Bearer ${cronSecret}` };

  await signIn(page, admin.email, password, "/app/documents");
  const pdfTitle = "Ordinary scanner retry after outage";
  const clean = await uploadOrdinaryDocument(page, org.slice(1, -1), primaryProperty, {
    title: pdfTitle, filename: "ordinary-scanner-retry.pdf", mime: "application/pdf",
    bytes: syntheticPdf(pdfTitle), type: "property_record",
  });
  const encrypted = await uploadOrdinaryDocument(page, org.slice(1, -1), primaryProperty, {
    title: "Benign encrypted scanner fixture", filename: "ordinary-encrypted.zip", mime: "application/zip",
    bytes: benignEncryptedZip, type: "property_record",
  });
  const files = [clean, encrypted];
  const download = ({ documentId, versionId }: typeof clean) => `/api/v1/documents/${documentId}/download?versionId=${versionId}`;
  const readScan = ({ documentId, versionId }: typeof clean) => read<ScanState>(`select jsonb_build_object(
    'jobId',j.id,'status',j.status,'uploadStatus',v.upload_status,'attempts',j.attempts,'workerRunId',j.worker_run_id,
    'expectedDigest',j.expected_sha256_hex,'versionDigest',v.sha256_hex,
    'sameStorageObject',j.storage_bucket=v.storage_bucket and j.storage_path=v.storage_path,
    'retryDelayMs',round(extract(epoch from (j.available_at-h.started_at))*1000),
    'errorCode',j.last_error,'verdict',j.verdict,'provider',j.provider_code,'reference',j.provider_reference,'scannedAt',v.malware_scanned_at,
    'auditEvents',(select count(*) from audit.audit_events a where a.organization_id=j.organization_id
      and a.resource_id=v.id and a.action_code='document.scanned'),
    'outboxEvents',(select count(*) from private.outbox_events o where o.organization_id=j.organization_id
      and o.aggregate_id=v.id and o.event_type='document.scanned'),
    'deadLetterAudits',(select count(*) from audit.audit_events a where a.organization_id=j.organization_id
      and a.resource_id=v.id and a.action_code='document.scanDeadLettered'),
    'exactSuccessPair',exists(select 1 from audit.audit_events a join private.outbox_events o using (organization_id,correlation_id)
      where a.organization_id=j.organization_id and a.resource_id=v.id and a.action_code='document.scanned'
        and a.after_data->>'documentScanJobId'=j.id::text and a.after_data->>'verdict'='clean'
        and o.aggregate_id=v.id and o.event_type='document.scanned' and o.payload->>'verdict'='clean'),
    'exactDeadLetter',exists(select 1 from audit.audit_events a where a.organization_id=j.organization_id
      and a.resource_id=v.id and a.action_code='document.scanDeadLettered' and a.after_data->>'documentScanJobId'=j.id::text
      and a.after_data->>'errorCode'='RELAY_HTTP_422' and a.after_data->>'retryable'='false'
      and a.after_data->>'attempts'='2'))
    from private.document_scan_jobs j join public.document_versions v on v.id=j.document_version_id and v.organization_id=j.organization_id
    join public.documents d on d.id=v.document_id and d.organization_id=v.organization_id
    left join private.runtime_heartbeats h on h.job='document-scans'
    where v.id=${quote(versionId)} and d.id=${quote(documentId)} and d.property_id=${quote(primaryProperty)} and d.organization_id=${org};`);
  const original = files.map(readScan);
  for (const [index, file] of files.entries()) {
    expect(original[index]).toMatchObject({
      status: "queued", attempts: 0, uploadStatus: "quarantined", expectedDigest: file.expectedDigest,
      versionDigest: file.expectedDigest, sameStorageObject: true, auditEvents: 0, outboxEvents: 0, deadLetterAudits: 0,
    });
    expect((await page.request.get(download(file), { maxRedirects: 0 })).status()).toBe(404);
  }

  const pause = await executeOwnedControl(control, ["stop-engine"], { timeout: 45_000 });
  expect(JSON.parse(pause.stdout)).toMatchObject({ action: "stop-engine", engineStopped: true, engineSocketClosed: true, relayUnchanged: true, relayHealthHttp: 503 });
  const failure = await request.get(cronPath, { headers });
  expect(failure.status()).toBe(502);
  const firstRun = await failure.json();
  expect(firstRun).toMatchObject({ claimed: 2, cleaned: 0, rejected: 0, failed: 2, unsettled: 0 });
  expect(firstRun.claimRunId).toMatch(/^[a-f0-9-]{36}$/);
  for (const [index, file] of files.entries()) {
    const blocked = readScan(file);
    expect(blocked).toMatchObject({
      jobId: original[index].jobId, status: "queued", uploadStatus: "quarantined", attempts: 1,
      workerRunId: firstRun.claimRunId, expectedDigest: file.expectedDigest, versionDigest: file.expectedDigest,
      errorCode: "RELAY_HTTP_503", sameStorageObject: true, verdict: null, reference: null, scannedAt: null,
      auditEvents: 0, outboxEvents: 0, deadLetterAudits: 0,
    });
    expect(blocked.retryDelayMs).toBeGreaterThanOrEqual(29_000);
    expect(blocked.retryDelayMs).toBeLessThan(60_000);
    expect((await page.request.get(download(file), { maxRedirects: 0 })).status()).toBe(404);
  }

  const restore = await executeOwnedControl(control, ["start-engine"], { timeout: 80_000 });
  expect(JSON.parse(restore.stdout)).toMatchObject({ action: "start-engine", engineRestarted: true, privateEngineSocket: true, relayUnchanged: true, relayHealthHttp: 200 });
  await expect.poll(() => read<boolean>(`select to_json(count(*) = 2 and bool_and(available_at <= clock_timestamp()))
    from private.document_scan_jobs where organization_id=${org} and status='queued'
      and id in (${quote(original[0].jobId)},${quote(original[1].jobId)});`), {
    timeout: 45_000, intervals: [1_000],
  }).toBe(true);
  const recovery = await request.get(cronPath, { headers });
  expect(recovery.status()).toBe(207);
  const secondRun = await recovery.json();
  expect(secondRun).toMatchObject({ claimed: 2, cleaned: 1, rejected: 0, failed: 1, unsettled: 0 });
  expect(secondRun.claimRunId).toMatch(/^[a-f0-9-]{36}$/);
  expect(secondRun.claimRunId).not.toBe(firstRun.claimRunId);

  const recovered = readScan(clean);
  const contained = readScan(encrypted);
  const recoveredReference = `clamav:${original[0].jobId}`;
  expect(recovered).toMatchObject({
    jobId: original[0].jobId, status: "succeeded", uploadStatus: "clean", attempts: 2,
    workerRunId: secondRun.claimRunId, expectedDigest: clean.expectedDigest, versionDigest: clean.expectedDigest,
    sameStorageObject: true, errorCode: null, verdict: "clean", provider: "relay", reference: recoveredReference,
    auditEvents: 1, outboxEvents: 1, exactSuccessPair: true, deadLetterAudits: 0,
  });
  expect(Number.isFinite(Date.parse(recovered.scannedAt!))).toBe(true);
  expect(contained).toMatchObject({
    jobId: original[1].jobId, status: "dead_letter", uploadStatus: "quarantined", attempts: 2,
    workerRunId: secondRun.claimRunId, expectedDigest: encrypted.expectedDigest, versionDigest: encrypted.expectedDigest,
    sameStorageObject: true, errorCode: "RELAY_HTTP_422", verdict: null, provider: null, scannedAt: null,
    auditEvents: 0, outboxEvents: 0, exactSuccessPair: false, deadLetterAudits: 1, exactDeadLetter: true,
  });
  expect((await page.request.get(download(encrypted), { maxRedirects: 0 })).status()).toBe(404);
  await page.goto(`/app/documents?documentId=${encrypted.documentId}`);
  await expect(page.getByText("Scan failed", { exact: true })).toBeVisible();
  await expect(page.getByText("The scan could not finish. This file remains quarantined.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download", exact: true })).toHaveCount(0);

  const signed = await page.request.get(download(clean), { maxRedirects: 0 });
  expect(signed.status()).toBe(303);
  const signedUrl = new URL(signed.headers().location!);
  expect(signedUrl.origin).toBe(apiOrigin);
  const recoveredContent = await page.request.get(signedUrl.href, { maxRedirects: 0 });
  expect(recoveredContent.status()).toBe(200);
  const downloadSha256 = sha256(await recoveredContent.body());
  expect(downloadSha256).toBe(clean.expectedDigest);

  const idle = await request.get(cronPath, { headers });
  expect(idle.status()).toBe(200);
  expect(await idle.json()).toMatchObject({ claimed: 0, cleaned: 0, rejected: 0, failed: 0, unsettled: 0 });
  expect(readScan(clean)).toMatchObject({ attempts: 2, auditEvents: 1, outboxEvents: 1 });
  expect(readScan(encrypted)).toMatchObject({ attempts: 2, auditEvents: 0, outboxEvents: 0, deadLetterAudits: 1 });

  await testInfo.attach("ordinary-clamav-outage-and-quarantine-receipt", {
    contentType: "application/json",
    body: JSON.stringify({
      failedCronStatus: 502, recoveredCronStatus: 207, outageClaims: 2, recoveryClaims: 2,
      firstClaimId: firstRun.claimRunId, secondClaimId: secondRun.claimRunId,
      engineOnlyStopped: true, backoffObserved: true, idleCronClaimed: 0,
      clean: { ...clean, jobId: recovered.jobId, status: recovered.status, attempts: recovered.attempts,
        auditEvents: recovered.auditEvents, outboxEvents: recovered.outboxEvents, downloadSha256 },
      encrypted: { ...encrypted, jobId: contained.jobId, status: contained.status, uploadStatus: contained.uploadStatus,
        attempts: contained.attempts, errorCode: contained.errorCode, deadLetterAudits: contained.deadLetterAudits,
        successAudits: contained.auditEvents, successOutbox: contained.outboxEvents, downloadDenied: true },
    }),
  });
});
