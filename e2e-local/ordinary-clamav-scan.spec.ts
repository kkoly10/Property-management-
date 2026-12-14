import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { syntheticPdf } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const cronPath = "/api/internal/cron/document-scans";
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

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
    const bytes = syntheticPdf(title);
    const expectedDigest = sha256(bytes);
    const originalFilename = "ordinary-scanner-fixture.pdf";
    const grantPath = "/api/v1/documents/upload-grants";
    const finalizePath = "/api/v1/documents/finalize";
    await operator.getByLabel("Document type").selectOption("owner_remittance_evidence");
    await operator.getByLabel("Location").selectOption(primaryProperty);
    await operator.getByLabel("Title").fill(title);
    await operator.locator("#document-file").setInputFiles({ name: originalFilename, mimeType: "application/pdf", buffer: bytes });
    const grantPromise = operator.waitForResponse((response) => new URL(response.url()).pathname === grantPath);
    const finalizePromise = operator.waitForResponse((response) => new URL(response.url()).pathname === finalizePath);
    await operator.getByRole("button", { name: "Upload securely" }).click();
    const [grant, final] = await Promise.all([grantPromise, finalizePromise]);
    expect(grant.status()).toBe(201);
    expect(grant.request().postDataJSON()).toEqual({
      organizationId: org.slice(1, -1),
      parent: { type: "property", id: primaryProperty },
      documentType: "owner_remittance_evidence", title, originalFilename, mimeType: "application/pdf", sizeBytes: bytes.length,
    });
    expect(final.status()).toBe(201);
    expect(final.request().postDataJSON().sha256Hex).toBe(expectedDigest);
    const { documentId, versionId } = await final.json();
    expect(documentId).toMatch(/^[a-f0-9-]{36}$/);
    expect(versionId).toMatch(/^[a-f0-9-]{36}$/);
    await expect(operator.getByText(/The document is quarantined/)).toBeVisible();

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
