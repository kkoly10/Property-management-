import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { syntheticPdf } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const title = "Original owner operating notice";
const listPath = "/owner/documents?lang=es-MX";
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
type Receipt = { acknowledgementId: string; documentDeliveryId: string; acknowledgementType: string; acknowledgedAt: string };

test("an owner recovers the exact Spanish document acknowledgement and retains the original file", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3282");
  const { sql, read, org, property, ownerA, ownerB, owners, admin, command, password } = await prepareLocalMaintenance();
  const ownerEntityId = owners[0].ownerEntityId;
  const providers = () => read<Record<string, number>>(`select jsonb_build_object(
    'stripeConnections',(select count(*) from public.provider_connections),
    'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
    'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
    'resendEvents',(select count(*) from private.resend_notification_events),
    'notificationDeliveries',(select count(*) from private.notification_deliveries));`);
  const baselineProviders = providers();
  const storage = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const [documentId, originalId, laterId] = Array.from({ length: 3 }, randomUUID);
  const originalBytes = syntheticPdf("original delivered version, one");
  const laterBytes = syntheticPdf("newer working version, two");
  const originalSha256 = sha256(originalBytes);
  const fixtureVersions = [[originalId, originalBytes, "original-version.pdf"], [laterId, laterBytes, "updated-version.pdf"]] as const;
  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
    values(${quote(documentId)},${org},${property},'policy',${quote(title)},${quote(admin.id)});`);
  for (const [index, [id, bytes, name]] of fixtureVersions.entries()) {
    const path = `fixtures/owner-document-deliveries/${id}.pdf`;
    const stored = await storage.storage.from("private-documents").upload(path, bytes, { contentType: "application/pdf", upsert: false });
    expect(stored.error).toBeNull();
    sql(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,uploaded_by,upload_status,supersedes_version_id)
      values(${quote(id)},${org},${quote(documentId)},${index + 1},'private-documents',${quote(path)},'application/pdf',
        ${bytes.length},${quote(sha256(bytes))},${quote(name)},${quote(admin.id)},'clean',${index === 0 ? "null" : quote(originalId)});`);
  }
  const { documentDeliveryId: deliveryId } = command(admin, `deliver_document_with_purpose(${org},${quote(originalId)},
    'owner_entity',${quote(ownerEntityId)},'portal',null,${quote(randomUUID())},false)`);
  const deliveryQ = quote(deliveryId);
  sql(`update public.document_deliveries set delivered_at=now()-interval '30 days' where id=${deliveryQ} and organization_id=${org};
    insert into public.document_deliveries(organization_id,document_version_id,recipient_user_id,recipient_relationship_type,
      recipient_relationship_id,delivery_channel,status,delivered_at)
    select ${org},${quote(laterId)},${quote(ownerA.id)},'owner_entity',${quote(ownerEntityId)},'portal','delivered',now()-interval '1 day'
    from generate_series(1,25);`);
  const detail = `/owner/documents?delivery=${deliveryId}&lang=es-MX`;
  const download = `/api/v1/document-deliveries/${deliveryId}/download`;
  const acknowledge = `/api/v1/document-deliveries/${deliveryId}/acknowledgements`;
  const scopeRequest = { organizationId: org.slice(1, -1), acknowledgementType: "received", evidenceHash: originalSha256 };

  await signIn(page, ownerA.email, password, "/owner");
  await page.goto("/owner?lang=es-MX");
  await expect(page.getByRole("main").getByRole("link", { name: "Documentos", exact: true })).toHaveAttribute("href", listPath);
  await page.getByRole("link", { name: "Documentos del propietario", exact: true }).click();
  await expect(page).toHaveURL(listPath);
  await expect(page.locator('[lang="es-MX"]').getByRole("heading", { name: "Documentos que te entregaron", exact: true })).toBeVisible();
  await expect(page.getByText("26 registros de entrega", { exact: true })).toBeVisible();
  await expect(page.locator(`a[href="${detail}"]`)).toHaveCount(0);
  await page.getByRole("link", { name: "Página siguiente", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("lang") === "es-MX" && url.searchParams.has("after"));
  await page.locator(`a[href="${detail}"]`).click();
  await expect(page).toHaveURL(detail);
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(page.getByText("Política · Versión 1", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Volver al registro de documentos", exact: true })).toHaveAttribute("href", listPath);
  await expect(page.getByRole("link", { name: "Descargar documento original", exact: true })).toHaveAttribute("href", download);
  const file = await page.request.get(download);
  expect(file.status()).toBe(200);
  expect(await file.body()).toEqual(originalBytes);
  expect((await page.request.get(`${download}?version=${laterId}`)).status()).toBe(409);

  const attempts: { key: string; body: string; receipt: Receipt }[] = [];
  await page.route(`**${acknowledge}`, async (route) => {
    const request = route.request();
    const response = await route.fetch();
    const receipt = await response.json() as Receipt;
    expect(response.status()).toBe(201);
    attempts.push({ key: request.headers()["idempotency-key"], body: request.postData()!, receipt });
    if (attempts.length === 1) await route.fulfill({ status: 502, json: { error: "Synthetic connection ended after the receipt was committed." } });
    else await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Confirmar recepción", exact: true }).click();
  await expect(page.getByText("No se pudo confirmar el acuse", { exact: true })).toBeVisible();
  expect(attempts).toHaveLength(1);
  await page.getByRole("button", { name: "Reintentar el mismo acuse de recibo", exact: true }).click();
  await expect(page.getByText("Recepción confirmada", { exact: true }).first()).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  const [{ key, body, receipt }] = attempts;
  expect(key).toMatch(/^[\da-f-]{36}$/);
  expect(JSON.parse(body)).toEqual(scopeRequest);
  expect(receipt).toMatchObject({ documentDeliveryId: deliveryId, acknowledgementType: "received" });

  const expectedRecord = { acknowledgementId: receipt.acknowledgementId, documentDeliveryId: deliveryId, evidenceHash: originalSha256,
    userId: ownerA.id, originalVersionId: originalId, completedKeys: 1, acknowledgements: 1, audit: 1, outbox: 1 };
  const firstRecord = read<typeof expectedRecord>(`select jsonb_build_object('acknowledgementId',a.id,'documentDeliveryId',a.document_delivery_id,
    'evidenceHash',a.evidence_hash,'userId',a.user_id,'originalVersionId',d.document_version_id,
    'completedKeys',(select count(*) from private.idempotency_records r where r.organization_id=${org}
      and r.actor_user_id=a.user_id and r.route='AcknowledgeDocumentDelivery' and r.state='completed'
      and r.idempotency_key=${quote(key)} and r.resource_id=a.id and r.response_body->>'acknowledgementId'=a.id::text),
    'acknowledgements',(select count(*) from public.document_acknowledgements where organization_id=${org} and document_delivery_id=d.id),
    'audit',(select count(*) from audit.audit_events where organization_id=${org} and action_code='document.acknowledged' and resource_id=a.id),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org} and event_type='document.acknowledged' and aggregate_id=a.id))
    from public.document_acknowledgements a join public.document_deliveries d on d.organization_id=a.organization_id and d.id=a.document_delivery_id
    where a.organization_id=${org} and a.document_delivery_id=${deliveryQ};`);
  expect(firstRecord).toEqual(expectedRecord);

  const other = await browser.newContext({ baseURL });
  try {
    const sibling = await other.newPage();
    await signIn(sibling, ownerB.email, password, "/owner");
    await sibling.goto(detail);
    await expect(sibling.getByText("La entrega no está disponible", { exact: true })).toBeVisible();
    await expect(sibling.getByRole("heading", { name: title, exact: true })).toHaveCount(0);
    expect((await sibling.request.get(download)).status()).toBe(404);
    const blocked = await sibling.request.post(acknowledge, { data: scopeRequest, headers: { "idempotency-key": key } });
    expect(blocked.status()).toBe(403);
    expect(await blocked.json()).toMatchObject({ code: "DOCUMENT_DELIVERY_FORBIDDEN" });
  } finally {
    await other.close();
  }

  sql(`update public.user_relationships set status='revoked' where organization_id=${org} and user_id=${quote(ownerA.id)}
    and relationship_type='owner_entity' and relationship_id=${quote(ownerEntityId)} and status='active';`);
  await page.reload();
  await expect(page.getByText("Recepción confirmada", { exact: true }).first()).toBeVisible();
  const retained = await page.request.get(download);
  expect(retained.status()).toBe(200);
  expect(await retained.body()).toEqual(originalBytes);
  expect(read<number>(`select to_json(count(*)) from public.document_acknowledgements where organization_id=${org}
    and document_delivery_id=${deliveryQ};`)).toBe(1);
  expect(providers()).toEqual(baselineProviders);
  await testInfo.attach("owner-document-acknowledgement-readback", { contentType: "application/json", body: JSON.stringify({
    ...firstRecord, organizationId: scopeRequest.organizationId, idempotencyKey: key, locale: "es-MX", pageSizes: [25, 1],
    localGatewayStatus: 502, canonicalStatuses: [201, 201], identicalRequestKeyAndReceipt: true,
    originalDownloadBeforeAndAfterRelationshipEnd: true, siblingDetailDownloadAndAckDenied: true,
    providerCountersUnchanged: true,
  }) });
});
