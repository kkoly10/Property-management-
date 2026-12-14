import { expect, test, type Locator, type Request, type Route } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { syntheticPdf } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const title = "Synthetic move-out evidence";
const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function expectChoices(select: Locator, versionIds: string[]) {
  const choices = select.locator('option:not([value=""])');
  await expect(choices).toHaveCount(versionIds.length);
  expect(await choices.evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value))).toEqual(versionIds);
}

async function attachmentSubmission(request: Request) {
  const headers = request.headers();
  const action = headers["next-action"];
  const contentType = headers["content-type"];
  const body = request.postDataBuffer();
  if (!action || !contentType?.startsWith("multipart/form-data;") || !body) {
    throw new Error("The inspection attachment did not submit a multipart server action.");
  }
  const form = await new Response(new Uint8Array(body), { headers: { "content-type": contentType } }).formData();
  return { action, fields: Array.from(form.entries(), ([name, value]) => {
    if (typeof value !== "string") throw new Error("The attachment request should only refer to an existing version.");
    return [name, value];
  }) };
}

test("an operator finds exact off-page inspection evidence and the finalized report keeps its pinned bytes", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3263");
  const fixture = await prepareLocalMaintenance();
  const { admin, predecessor, command, org, property, episode, password, read, sql, today, nonce } = fixture;
  const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const service = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const actor = createClient(api, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
  const tenancyId = episode.tenancyId as string;
  const tenancy = quote(tenancyId);
  const unitId = read<string>(`select to_json(unit_id) from public.tenancies where id=${tenancy};`);
  const organizationId = read<string>(`select to_json(organization_id) from public.tenancies where id=${tenancy};`);
  const inspectionPath = `/app/tenancies/${tenancyId}/inspections`;
  const observedDate = read<string>("select to_json((now() at time zone 'America/New_York')::date);");
  const foreignUnit = command(admin, `create_unit(${org},${property},null,'102','Neighbor',2,1,700,${quote(randomUUID())})`).unitId as string;
  const siblingLeaseDoc = randomUUID();
  const file = syntheticPdf("inspection exact version " + nonce);
  const digest = digestOf(file);
  sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title)
    values(${quote(siblingLeaseDoc)},${org},${property},${quote(foreignUnit)},'signed_lease','Synthetic neighbor lease');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status)
      values(${quote(randomUUID())},${org},${quote(siblingLeaseDoc)},1,'private-documents',${quote("fixtures/" + siblingLeaseDoc + ".pdf")},
        'application/pdf',${file.length},${quote(digest)},'neighbor-lease.pdf','clean');`);
  const siblingHousehold = { displayName: "Neighbor household", members: [
    { firstName: "Neighbor", lastName: "Resident", email: `neighbor-${nonce}@example.invalid`, primaryContact: true, financiallyResponsible: true },
  ] };
  const siblingLease = { source: "operator_supplied", startDate: observedDate, endDate: "", rentAmountMinor: 80000,
    currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: siblingLeaseDoc };
  const foreignTenancy = command(admin, `activate_existing_lease(${org},${property},${quote(foreignUnit)},
    ${quote(JSON.stringify(siblingHousehold))}::jsonb,${quote(JSON.stringify(siblingLease))}::jsonb,
    0,${quote(today)},${quote(randomUUID())})`).tenancyId as string;

  const versionIds = Array.from({ length: 34 }, () => randomUUID()).sort();
  const chosen = versionIds[33];
  const unlinked = versionIds[32];
  const documentId = randomUUID();
  const filename = "Hallway-Latch-Exact.pdf";
  const propertyId = read<string>(`select to_json(property_id) from public.tenancies where id=${tenancy};`);
  const storagePath = `organizations/${organizationId}/unit/${unitId}/${chosen}/${filename}`;
  expect((await service.storage.from("private-documents").upload(storagePath, file, { contentType: "application/pdf" })).error).toBeNull();

  const foreignUnitVersion = randomUUID();
  const foreignTenancyVersion = randomUUID();
  const evidence = versionIds.map((versionId, index) => ({
    versionId, documentId: versionId === chosen ? documentId : randomUUID(),
    filename: versionId === chosen ? filename : `bathroom-pipe-${index + 1}.pdf`,
    unit: quote(unitId), tenancy: "null",
  }));
  evidence.push({ versionId: foreignUnitVersion, documentId: randomUUID(), filename: "foreign-unit.pdf",
    unit: quote(foreignUnit), tenancy: "null" });
  evidence.push({ versionId: foreignTenancyVersion, documentId: randomUUID(), filename: "foreign-tenancy.pdf",
    unit: "null", tenancy: quote(foreignTenancy) });
  sql(`begin;
    insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title)
    values ${evidence.map((row) => `(${quote(row.documentId)},${org},${property},${row.unit},${row.tenancy},'deposit_evidence',${quote(title)})`).join(",")};
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status)
    values ${evidence.map((row) => `(${quote(row.versionId)},${org},${quote(row.documentId)},1,'private-documents',
      ${quote(row.versionId === chosen ? storagePath : "fixtures/" + row.versionId + ".pdf")},'application/pdf',${file.length},
      ${quote(digest)},${quote(row.filename)},'clean')`).join(",")};
    commit;`);
  const effects = () => read<Record<string, number>>(`begin read only;
    select jsonb_build_object('journals',(select count(*) from public.journal_transactions where organization_id=${org}),
      'stripeConnections',(select count(*) from public.provider_connections),
      'paymentWebhooks',(select count(*) from private.provider_webhook_events),
      'billingWebhooks',(select count(*) from private.platform_billing_events),
      'mailEvents',(select count(*) from private.resend_notification_events),
      'notificationDeliveries',(select count(*) from private.notification_deliveries));
    commit;`);
  const before = effects();

  const allowed = new Set([baseURL, new URL(api).origin]);
  await page.context().route("**/*", (route) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await actor.auth.signInWithPassword({ email: predecessor.email, password })).error).toBeNull();
  await signIn(page, predecessor.email, password, inspectionPath);
  await page.getByRole("link", { name: "New inspection" }).click();
  await page.getByLabel("Purpose", { exact: true }).selectOption("move_out");
  await page.getByLabel("Observed date").fill(observedDate);
  await page.getByLabel("Room or item").fill("Hall closet latch");
  await page.getByLabel("Condition", { exact: true }).selectOption("needs_attention");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await page.waitForURL((url) => url.pathname === inspectionPath && url.searchParams.has("inspection"));
  const initial = new URL(page.url());
  const inspectionId = initial.searchParams.get("inspection")!;
  const reportPath = initial.pathname + initial.search;
  const inspection = quote(inspectionId);
  const linked = page.locator("section").filter({ has: page.getByRole("heading", { name: "Linked evidence", exact: true }) });
  const scanned = linked.getByRole("combobox", { name: "Scanned version", exact: true });
  const attach = linked.getByRole("button", { name: "Attach evidence", exact: true });
  const search = linked.getByRole("searchbox", { name: "Search scanned version", exact: true });
  const submitSearch = linked.getByRole("button", { name: "Search scanned version options", exact: true });
  const loadMore = linked.getByRole("button", { name: "Load more scanned version options", exact: true });
  const rpcScope = { p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId };
  const attachDirect = (versionId: string) => actor.rpc("attach_condition_inspection_evidence", { ...rpcScope, p_version_id: versionId });
  const pinned = linked.getByRole("link", { name: `${title} · version 1`, exact: true });
  const downloadPath = `/api/v1/documents/${documentId}/download?versionId=${chosen}`;
  const optionsPath = `/api/v1/tenancies/${tenancyId}/inspections/${inspectionId}/evidence-options`;
  async function readOptions(action: () => Promise<void>) {
    const pending = page.waitForResponse((response) => new URL(response.url()).pathname === optionsPath
      && response.request().method() === "POST");
    await action();
    const response = await pending;
    expect(response.status()).toBe(200);
    return {
      request: response.request().postDataJSON(),
      body: await response.json() as { total: number; items: { versionId: string }[]; nextId: string | null },
    };
  }
  async function findEvidence(query: string) {
    await search.fill(query);
    const result = await readOptions(() => submitSearch.click());
    expect(result.request).toMatchObject({ query });
    return result.body;
  }
  async function expectPinnedBytes() {
    await expect(pinned).toHaveAttribute("href", downloadPath);
    const signed = await page.request.get(downloadPath, { maxRedirects: 0 });
    expect(signed.status()).toBe(303);
    const source = new URL(signed.headers().location!);
    expect(source.origin).toBe(new URL(api).origin);
    const response = await page.request.get(source.href, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(digestOf(await response.body())).toBe(digest);
  }

  await test.step("traverse 34 tied choices and recover the last exact version by literal filename", async () => {
    await expectChoices(scanned, versionIds.slice(0, 25));
    await expect(scanned.locator(`option[value="${chosen}"]`)).toHaveCount(0);
    const next = await readOptions(() => loadMore.click());
    expect(next.request).toMatchObject({ afterId: versionIds[24] });
    expect(next.body).toMatchObject({ total: 34, nextId: null });
    expect(next.body.items.map((item) => item.versionId)).toEqual(versionIds.slice(25));
    await expectChoices(scanned, versionIds);
    await expect(loadMore).toHaveCount(0);
    await scanned.selectOption(chosen);
    await expect(scanned).toHaveValue(chosen);
    await expect(page).toHaveURL((url) => url.pathname === inspectionPath && url.searchParams.get("evidenceVersion") === chosen);
    await page.reload();
    await expect(scanned).toHaveValue(chosen);

    await page.goto(reportPath);
    expect(await findEvidence("hALLWAY-lATCH-eXACT.pDF")).toMatchObject({ total: 1, items: [{ versionId: chosen }] });
    await expectChoices(scanned, [chosen]);
    await expect(scanned.locator(`option[value="${chosen}"]`)).toHaveText(`${title} · version 1 · ${filename}`);
    await expect(loadMore).toHaveCount(0);
  });

  await test.step("omit separate unit and tenancy evidence from lookup and refuse both exact writes", async () => {
    for (const [foreignName, versionId] of [["foreign-unit.pdf", foreignUnitVersion], ["foreign-tenancy.pdf", foreignTenancyVersion]]) {
      expect(await findEvidence(foreignName)).toMatchObject({ total: 0, items: [] });
      await expect(scanned.locator(`option[value="${versionId}"]`)).toHaveCount(0);
      const { error } = await attachDirect(versionId);
      expect(error).toMatchObject({ code: "P0002", message: "INSPECTION_EVIDENCE_UNAVAILABLE" });
    }
    expect(read<number>(`select to_json(count(*)) from private.condition_inspection_evidence where inspection_id=${inspection};`)).toBe(0);
  });

  const attachmentCounts = () => read<{ bindings: number; attachments: number; audits: number }>(`begin read only;
    select jsonb_build_object(
      'bindings',(select count(*) from private.tenancy_deposit_evidence b where b.organization_id=${org}
        and b.tenancy_id=${tenancy} and b.evidence_version_id=${quote(chosen)}),
      'attachments',(select count(*) from private.condition_inspection_evidence e where e.inspection_id=${inspection}
        and e.evidence_version_id=${quote(chosen)} and e.evidence_sha256=${quote(digest)} and e.linked_by=${quote(predecessor.id)}),
      'audits',(select count(*) from audit.audit_events e where e.organization_id=${org} and e.resource_id=${inspection}
        and e.action_code='condition_inspection.evidence_attached' and e.after_data->>'versionId'=${quote(chosen)}));
    commit;`);
  const linkedHref = `${inspectionPath}?inspection=${inspectionId}&evidenceVersion=${chosen}#linked-inspection-evidence-${chosen}`;

  await test.step("recover the exact attached private version after a committed response is lost", async () => {
    expect(await findEvidence(filename)).toMatchObject({ total: 1, items: [{ versionId: chosen }] });
    await expectChoices(scanned, [chosen]);
    await scanned.selectOption(chosen);
    expect(attachmentCounts()).toEqual({ bindings: 0, attachments: 0, audits: 0 });
    const endpoint = (url: URL) => url.origin === baseURL && url.pathname === inspectionPath;
    const isAttachment = (request: Request) => request.method() === "POST"
      && Boolean(request.headers()["next-action"]) && endpoint(new URL(request.url()));
    let first: Awaited<ReturnType<typeof attachmentSubmission>> | undefined;
    let committed: ReturnType<typeof attachmentCounts> | undefined;
    const dropCommitted = async (route: Route) => {
      if (first || !isAttachment(route.request())) return route.fallback();
      try {
        first = await attachmentSubmission(route.request());
        expect(first.fields.map(([, value]) => value)).toEqual(expect.arrayContaining([
          organizationId, tenancyId, inspectionId, chosen, predecessor.id,
        ]));
        expect((await route.fetch({ maxRedirects: 0, maxRetries: 0 })).status()).toBe(200);
        committed = attachmentCounts();
        expect(committed).toEqual({ bindings: 1, attachments: 1, audits: 1 });
      } finally {
        await route.abort("connectionreset");
      }
    };
    await page.route(endpoint, dropCommitted);
    const retry = linked.getByRole("button", { name: "Retry same attachment", exact: true });
    try {
      await attach.click();
      await expect(linked.getByRole("alert")).toHaveText("The evidence attachment could not be confirmed.");
      await expect(retry).toBeFocused();
      await expect(scanned).toHaveValue(chosen);
      await expect(scanned).toBeDisabled();
      await expect(search).toBeDisabled();
      await expect(linked.getByText("Evidence attached.", { exact: false })).toHaveCount(0);
    } finally {
      await page.unroute(endpoint, dropCommitted);
    }
    if (!first || !committed) throw new Error("The attachment did not commit before the response was interrupted.");

    const readback = linked.getByRole("link", { name: "Check linked evidence (opens in a new tab)", exact: true });
    await expect(readback).toHaveAttribute("href", linkedHref);
    const [history] = await Promise.all([page.context().waitForEvent("page"), readback.click()]);
    try {
      await expect(history).toHaveURL(linkedHref);
      await expect(history.locator(`#linked-inspection-evidence-${chosen}`).getByRole("link")).toHaveAttribute("href", downloadPath);
      expect(attachmentCounts()).toEqual(committed);
    } finally {
      await history.close();
    }

    const replayed = page.waitForResponse((response) => isAttachment(response.request()));
    await retry.click();
    const response = await replayed;
    expect(response.status()).toBe(200);
    expect(await attachmentSubmission(response.request())).toEqual(first);
    await expect(linked.getByRole("link", { name: "View linked evidence", exact: true })).toHaveAttribute("href", linkedHref);
    await expectPinnedBytes();
    expect(attachmentCounts()).toEqual(committed);
    await testInfo.attach("inspection-evidence-attach-recovery", {
      contentType: "application/json",
      body: JSON.stringify({ tenancyId, inspectionId, versionId: chosen, documentId, sha256: digest, ...committed,
        committedBeforeResponseLoss: true, identicalAttachment: true, exactScopedReadback: true }),
    });
  });

  await test.step("finalize normally, keep the existing link and reject another eligible attachment", async () => {
    await page.getByRole("button", { name: "Finalize inspection", exact: true }).click();
    await expect(page.getByText(/Observed .* · Finalized/)).toBeVisible();
    await expect(attach).toHaveCount(0);
    await expect(scanned).toHaveCount(0);
    await expect(search).toHaveCount(0);
    await expectPinnedBytes();
    const beforeReplay = attachmentCounts();
    expect((await attachDirect(chosen)).error).toBeNull();
    expect(attachmentCounts()).toEqual(beforeReplay);
    const { error } = await attachDirect(unlinked);
    expect(error).toMatchObject({ code: "23514", message: "INSPECTION_FINALIZED" });
  });

  const receipt = read(`begin read only;
    select jsonb_build_object('inspectionId',i.id,'tenancyId',i.tenancy_id,'finalized',i.finalized_at is not null,
      'attached',(select jsonb_agg(jsonb_build_object('versionId',e.evidence_version_id,'sha256',e.evidence_sha256,
        'linkedBy',e.linked_by,'tenancyId',b.tenancy_id,'documentId',v.document_id)) from private.condition_inspection_evidence e
        join private.tenancy_deposit_evidence b on b.evidence_version_id=e.evidence_version_id
        join public.document_versions v on v.id=e.evidence_version_id where e.inspection_id=i.id),
      'attachAudits',(select jsonb_agg(jsonb_build_object('actor',e.actor_user_id,'data',e.after_data)) from audit.audit_events e
          where e.organization_id=${org} and e.resource_id=i.id and e.action_code='condition_inspection.evidence_attached'))
    from private.tenancy_condition_inspections i where i.id=${inspection} and i.organization_id=${org};
    commit;`);
  expect(receipt).toEqual({ inspectionId, tenancyId, finalized: true,
    attached: [{ versionId: chosen, documentId, sha256: digest, linkedBy: predecessor.id, tenancyId }],
    attachAudits: [{ actor: predecessor.id, data: { versionId: chosen, tenancyId, sha256: digest } }],
  });
  const after = effects();
  expect(after).toEqual(before);
  await testInfo.attach("inspection-evidence-picker-native-readback", {
    contentType: "application/json", body: JSON.stringify({
      organizationId, propertyId, unitId, receipt, pageSizes: [25, 9], literalFilenameMatch: true,
      foreignUnitVersionDenied: true, foreignTenancyVersionDenied: true, finalizedNewAttachmentDenied: true,
      downloadedSha256: digest, before, after,
    }, null, 2),
  });
});
