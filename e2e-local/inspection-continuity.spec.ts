import { createHash, randomUUID } from "node:crypto";
import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";
import { submittedNextActionFields } from "./submitted-next-action-form";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVQAAAABJRU5ErkJggg==", "base64");
const checksum = createHash("sha256").update(png).digest("hex");
const finding = "Hall closet latch";
const comments = {
  acknowledged: "I received this exact move-out inspection.",
  disagreed: "The hall closet latch was loose before move-out.",
};
const moveInObservations = {
  item: "The latch catches when the closet door is lifted.",
  report: "The move-in walkthrough included the hall closet.",
  disagreement: "The closet did not latch even when the door was lifted at move-in.\nThe latch moved loosely in its frame.",
};
const comparisonLabel = "Compare with the previous finalized inspection";
const evidenceTitle = "Synthetic private latch photograph";
const notice = "The external deposit register records a $25 deduction for the latch.";
const repairTitle = "Adjust hall closet latch";
const repairInstructions = "Adjust the latch and confirm that the closet door closes securely.";

async function inspectionSubmission(request: Request) {
  const headers = request.headers();
  const action = headers["next-action"];
  const contentType = headers["content-type"];
  const body = request.postDataBuffer();
  if (!action || !contentType?.startsWith("multipart/form-data;") || !body) {
    throw new Error("The inspection action did not submit multipart form data.");
  }
  const form = await new Response(new Uint8Array(body), { headers: { "content-type": contentType } }).formData();
  const fields = Array.from(form.entries(), ([name, value]) => {
    if (typeof value !== "string") throw new Error("The inspection action unexpectedly contained a file.");
    return [name, value];
  });
  return { action, fields };
}

test("scanned inspection evidence supports distinct resident responses, a repair, and a private deposit notice", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3129");
  const { admin, resident, coResident, password, org, episode, read, command, nonce } = await prepareLocalMaintenance({ withCoResident: true });
  expect(coResident).toBeTruthy();
  const tenancyId = episode.tenancyId;
  const tenancy = quote(tenancyId);
  const inspectionPath = `/app/tenancies/${tenancyId}/inspections`;
  const closeoutPath = `/app/tenancies/${tenancyId}/closeout`;
  const depositPath = `/api/v1/tenancies/${tenancyId}/deposit`;
  const residentPath = "/home/inspections";
  const spanishRegister = `${residentPath}?lang=es-MX`;
  const residentReport = (deliveryId: string, spanish = false) => `${residentPath}?inspection=${deliveryId}${spanish ? "&lang=es-MX" : ""}`;
  const dateLabel = (date: string) => new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(date));
  const amountLabel = (amount: number) => new Intl.NumberFormat("es-MX", { style: "currency", currency: "USD" }).format(amount);
  const { moveInOn, localDate } = read<{ moveInOn: string; localDate: string }>(`select jsonb_build_object(
    'moveInOn',t.possession_start,'localDate',(now() at time zone p.time_zone)::date)
    from public.tenancies t join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    where t.organization_id=${org} and t.id=${tenancy};`);
  expect(moveInOn < localDate).toBe(true);
  const journalCount = () => read<number>(`select to_json(count(*)) from public.journal_transactions where organization_id=${org};`);
  const depositEntries = () => read<Record<string, unknown>[]>(`select jsonb_agg(to_jsonb(e) order by e.version)
    from private.tenancy_deposit_entries e where e.organization_id=${org} and e.tenancy_id=${tenancy};`);
  const deliveriesAccepted = () => read<number>(`select to_json(count(*)) from private.notification_deliveries d
    join private.notification_jobs j on j.id=d.notification_job_id where j.organization_id=${org} and d.status in ('accepted','delivered');`);
  const originalJournalCount = journalCount();
  const originalDeliveriesAccepted = deliveriesAccepted();
  const contexts = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 1024, height: 900 } }),
    browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }),
    browser.newContext({ baseURL, viewport: { width: 768, height: 920 } }),
  ]);
  const [operator, primary, secondary] = await Promise.all(contexts.map((context) => context.newPage()));
  const unavailableLabel = "Previous finalized inspection unavailable";
  const comparisonUnavailable = operator.getByRole("heading", { name: unavailableLabel, exact: true });
  const retryComparison = operator.getByRole("button", { name: "Retry comparison", exact: true });
  const comparisonRoutine = "get_previous_finalized_condition_inspection";
  const readPrevious = (id: string) => command(admin, `${comparisonRoutine}(${org},${tenancy},${quote(id)})`);
  const post = (page: Page, path: string) => page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === path);

  async function createDraft(purpose: "move_in" | "move_out", observedOn: string, condition: "worn" | "needs_attention") {
    await operator.getByRole("link", { name: "New inspection" }).click();
    await operator.getByLabel("Purpose", { exact: true }).selectOption(purpose);
    await operator.getByLabel("Observed date").fill(observedOn);
    await operator.getByLabel("Room or item").fill(finding);
    await operator.getByLabel("Condition", { exact: true }).selectOption(condition);
    if (purpose === "move_in") {
      await operator.getByLabel("Item notes", { exact: true }).fill(moveInObservations.item);
      await operator.getByLabel("Inspection notes", { exact: true }).fill(moveInObservations.report);
    }
    await operator.getByRole("button", { name: "Save draft", exact: true }).click();
    await operator.waitForURL((url) => url.pathname === inspectionPath && url.searchParams.has("inspection"));
    const url = new URL(operator.url());
    const inspectionId = url.searchParams.get("inspection")!;
    expect(inspectionId).toMatch(/^[0-9a-f-]{36}$/);
    return { inspectionId, reportPath: `${inspectionPath}${url.search}` };
  }

  function readInspection(id: string) {
    return read<{ report: Record<string, unknown>; deliveries: { id: string; recipient_user_id: string }[]; responses: Record<string, unknown>[] }>(`
      select jsonb_build_object('report',to_jsonb(i),
        'deliveries',(select coalesce(jsonb_agg(to_jsonb(d) order by d.id),'[]'::jsonb)
          from private.condition_inspection_deliveries d where d.inspection_id=i.id),
        'responses',(select coalesce(jsonb_agg(to_jsonb(r) order by r.delivery_id),'[]'::jsonb)
          from private.condition_inspection_responses r join private.condition_inspection_deliveries d on d.id=r.delivery_id
          where d.inspection_id=i.id))
      from private.tenancy_condition_inspections i where i.organization_id=${org} and i.tenancy_id=${tenancy} and i.id=${quote(id)};`);
  }

  async function saveDeposit(version: number) {
    const response = post(operator, depositPath);
    await operator.getByRole("button", { name: "Save deposit record", exact: true }).click();
    const result = await response;
    expect(result.status(), await result.text()).toBe(200);
    const receipt = await result.json() as { tenancyId: string; entryId: string; version: number };
    expect(receipt).toMatchObject({ tenancyId, version });
    await expect(operator.getByText("Deposit record saved.", { exact: true })).toBeVisible();
    await operator.reload();
    return receipt.entryId;
  }

  try {
    await signIn(operator, admin.email, password, inspectionPath);
    const moveIn = await test.step("finalize and share the move-in report, then record one resident’s disagreement", async () => {
      const earlier = await createDraft("move_in", moveInOn, "worn");
      const finalize = operator.getByRole("button", { name: "Finalize inspection", exact: true });
      await finalize.click();
      await expect(finalize).toHaveCount(0);
      await expect(operator.getByRole("heading", { name: "Move-in inspection", exact: true })).toBeVisible();
      expect(readPrevious(earlier.inspectionId)).toBeNull();
      await expect(operator.getByText(comparisonLabel, { exact: true })).toHaveCount(0);
      await expect(comparisonUnavailable).toHaveCount(0);
      await expect(retryComparison).toHaveCount(0);
      await operator.getByLabel("Recipient", { exact: true }).selectOption({ label: "Fixture Resident" });
      await operator.getByRole("button", { name: "Share report", exact: true }).click();
      await expect(operator.getByText("Awaiting response", { exact: true })).toBeVisible();

      const shared = readInspection(earlier.inspectionId);
      expect(shared.report).toMatchObject({ id: earlier.inspectionId, tenancy_id: tenancyId, purpose: "move_in", observed_on: moveInOn,
        finalized_by: admin.id, finalized_at: expect.any(String), version: 2, notes: moveInObservations.report,
        checklist: [{ label: finding, condition: "worn", notes: moveInObservations.item }] });
      expect(shared.deliveries).toEqual([expect.objectContaining({ recipient_user_id: resident.id, created_by: admin.id,
        id: expect.stringMatching(/^[0-9a-f-]{36}$/) })]);
      expect(shared.responses).toEqual([]);
      const deliveryId = shared.deliveries[0].id;
      const deliveredPath = residentReport(deliveryId, true);
      await Promise.all([signIn(primary, resident.email, password, "/home"), signIn(secondary, coResident.email, password, residentPath)]);
      await primary.goto("/home?lang=es-MX");
      await primary.getByRole("link", { name: "Inspecciones del estado de la vivienda", exact: true }).click();
      await expect(primary).toHaveURL(spanishRegister);
      await expect(primary.getByRole("heading", { name: "Informes compartidos", exact: true })).toBeVisible();
      await expect(primary.getByRole("link", { name: "Volver al inicio", exact: true })).toHaveAttribute("href", "/home?lang=es-MX");
      const primaryLink = primary.getByRole("link", { name: `Entrada · ${dateLabel(moveInOn)}`, exact: true });
      await expect(primaryLink).toHaveAttribute("href", deliveredPath);
      await expect(secondary.getByRole("link", { name: `Move-in · ${moveInOn}`, exact: true })).toHaveCount(0);
      await Promise.all([primaryLink.click(), secondary.goto(residentReport(deliveryId))]);
      await expect(primary).toHaveURL(deliveredPath);
      await expect(primary.getByRole("heading", { name: "Inspección de entrada", exact: true })).toBeVisible();
      await expect(primary.getByText(moveInObservations.item, { exact: true })).toBeVisible();
      await expect(primary.getByText(moveInObservations.report, { exact: true })).toBeVisible();
      await expect(secondary.getByText("This inspection is unavailable.", { exact: true })).toBeVisible();
      await expect(secondary.getByRole("button", { name: "Record disagreement", exact: true })).toHaveCount(0);
      await expect(secondary.getByText(moveInObservations.report, { exact: true })).toHaveCount(0);

      await test.step("recover the resident’s exact committed disagreement at 320 pixels", async () => {
        await primary.setViewportSize({ width: 320, height: 740 });
        const residentActionUrl = (url: URL) => url.origin === baseURL && url.pathname === residentPath;
        const isResidentAction = (request: Request) => request.method() === "POST" && request.headers()["next-action"]
          && residentActionUrl(new URL(request.url()));
        const readResponse = () => read<{
          receipt: { delivery_id: string; decision: string; comment: string; recorded_at: string; operation_id: string } | null;
          audits: { actorId: string; operationId: string; decision: string }[];
          events: { operationId: string; decision: string }[];
        }>(`
          begin read only; select jsonb_build_object('receipt',to_jsonb(r),
            'audits',coalesce((select jsonb_agg(jsonb_build_object('actorId',a.actor_user_id,'operationId',a.correlation_id,
              'decision',a.after_data->>'decision')) from audit.audit_events a where a.organization_id=i.organization_id
              and a.resource_id=i.id and a.action_code='condition_inspection.responded' and a.after_data->>'deliveryId'=d.id::text),'[]'::jsonb),
            'events',coalesce((select jsonb_agg(jsonb_build_object('operationId',e.correlation_id,'decision',e.payload->>'decision'))
              from private.outbox_events e where e.organization_id=i.organization_id and e.aggregate_id=i.id
              and e.event_type='condition_inspection.responded' and e.payload->>'deliveryId'=d.id::text),'[]'::jsonb))
          from private.tenancy_condition_inspections i join private.condition_inspection_deliveries d on d.inspection_id=i.id
          left join private.condition_inspection_responses r on r.delivery_id=d.id
          where i.organization_id=${org} and i.tenancy_id=${tenancy} and i.id=${quote(earlier.inspectionId)}
            and d.id=${quote(deliveryId)} and d.recipient_user_id=${quote(resident.id)}; commit;`);
        expect(readResponse()).toEqual({ receipt: null, audits: [], events: [] });
        const comment = primary.getByLabel("Comentario", { exact: true });
        const disagree = primary.getByRole("button", { name: "Registrar desacuerdo", exact: true });
        const retry = primary.getByRole("button", { name: "Reintentar la misma respuesta", exact: true });
        let intercepted = false;
        let submitted: Awaited<ReturnType<typeof inspectionSubmission>> | undefined;
        let committed: ReturnType<typeof readResponse> | undefined;
        const loseFirstResponse = async (route: Route) => {
          if (intercepted || !isResidentAction(route.request())) return route.fallback();
          intercepted = true;
          try {
            submitted = await inspectionSubmission(route.request());
            expect((await route.fetch({ maxRedirects: 0, maxRetries: 0 })).status()).toBe(200);
            committed = readResponse();
            expect(committed.receipt).toMatchObject({ delivery_id: deliveryId, decision: "disagreed",
              comment: moveInObservations.disagreement, recorded_at: expect.any(String), operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
          } finally {
            await route.abort("connectionreset");
          }
        };
        await primary.route(residentActionUrl, loseFirstResponse);
        try {
          await comment.fill(moveInObservations.disagreement);
          await disagree.click();
          await expect(primary.getByRole("alert").filter({ hasText: "No se pudo confirmar tu respuesta." })).toBeVisible();
          await expect(retry).toBeFocused();
          await expect(primary.getByRole("link", { name: "Consultar la respuesta registrada (se abre en otra pestaña)", exact: true }))
            .toHaveAttribute("href", deliveredPath);
          await expect(comment).toHaveValue(moveInObservations.disagreement);
          await expect(comment).toBeDisabled();
          await expect(disagree).toBeDisabled();
          await expect(primary.getByRole("button", { name: "Confirmar recepción", exact: true })).toBeDisabled();
        } finally {
          await primary.unroute(residentActionUrl, loseFirstResponse);
        }
        if (!submitted || !committed || !committed.receipt) throw new Error("The disagreement did not commit before its response was lost.");
        const { receipt } = committed;
        expect(committed.audits).toEqual([{ actorId: resident.id, operationId: receipt.operation_id, decision: "disagreed" }]);
        expect(committed.events).toEqual([{ operationId: receipt.operation_id, decision: "disagreed" }]);
        expect(submitted.fields.map(([, value]) => value.replace(/\r\n/g, "\n"))).toEqual(expect.arrayContaining([
          deliveryId, resident.id, "disagreed", moveInObservations.disagreement, receipt.operation_id,
        ]));

        const replayResponse = primary.waitForResponse((response) => Boolean(isResidentAction(response.request())));
        await retry.click();
        const replay = await replayResponse;
        expect(replay.status()).toBe(200);
        expect(await inspectionSubmission(replay.request())).toEqual(submitted);
        await expect(primary.getByText("Desacuerdo registrado", { exact: true })).toBeVisible();
        await expect(primary.getByText(moveInObservations.disagreement, { exact: true })).toBeVisible();
        expect(readResponse()).toEqual(committed);
        await secondary.goto(deliveredPath);
        await expect(secondary.getByText("Esta inspección no está disponible.", { exact: true })).toBeVisible();
        await expect(secondary.getByText(moveInObservations.disagreement, { exact: true })).toHaveCount(0);
        await expect(secondary.getByRole("button", { name: "Reintentar la misma respuesta", exact: true })).toHaveCount(0);
        await testInfo.attach("inspection-resident-response-recovery", { contentType: "application/json", body: JSON.stringify({
          inspectionId: earlier.inspectionId, deliveryId, decision: receipt.decision, recordedAt: receipt.recorded_at,
          receipts: 1, audits: committed.audits.length, events: committed.events.length, exactSubmissionReplay: true, wrongRecipientDenied: true,
        }) });
        await expect.poll(() => primary.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
          .toBeLessThanOrEqual(1);
        await primary.setViewportSize({ width: 390, height: 844 });
      });
      const original = readInspection(earlier.inspectionId);
      expect(original).toEqual({ ...shared, responses: [expect.objectContaining({ delivery_id: deliveryId, decision: "disagreed",
        comment: moveInObservations.disagreement, recorded_at: expect.any(String), operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/) })] });
      await operator.reload();
      await expect(operator.getByText(moveInObservations.disagreement, { exact: true })).toBeVisible();
      return { ...earlier, deliveryId, deliveredPath, original };
    });

    const { inspectionId, reportPath } = await createDraft("move_out", localDate, "needs_attention");
    expect(inspectionId).not.toBe(moveIn.inspectionId);
    expect(readPrevious(inspectionId)).toBeNull();
    await expect(operator.getByText(comparisonLabel, { exact: true })).toHaveCount(0);
    await expect(comparisonUnavailable).toHaveCount(0);
    await expect(retryComparison).toHaveCount(0);
    const inspection = quote(inspectionId);

    const evidence = await test.step("upload actual private bytes, enforce quarantine, and link the exact scanned version", async () => {
      await operator.goto(closeoutPath);
      await operator.getByText("Upload deduction evidence", { exact: true }).click();
      await operator.getByLabel("Title", { exact: true }).fill(evidenceTitle);
      await operator.getByLabel("File", { exact: true }).setInputFiles({ buffer: png, mimeType: "image/png", name: "latch-fixture.png" });
      const finalized = post(operator, "/api/v1/documents/finalize");
      await operator.getByRole("button", { name: "Upload securely", exact: true }).click();
      const uploaded = await finalized;
      expect(uploaded.status(), await uploaded.text()).toBe(201);
      const version = await uploaded.json() as { documentId: string; versionId: string };
      expect(version.versionId).toMatch(/^[0-9a-f-]{36}$/);
      const downloadPath = `/api/v1/documents/${version.documentId}/download?versionId=${version.versionId}`;
      await expect(operator.getByText(/upload verified.*quarantined/i)).toBeVisible();
      await operator.goto(reportPath);
      await expect(operator.getByText("No matching scanned versions.", { exact: true })).toBeVisible();
      expect((await operator.request.get(downloadPath)).status()).toBe(404);

      const runId = randomUUID();
      const queue = read<{ jobs: { documentScanJobId: string; documentVersionId: string; expectedSha256Hex: string }[] }>(
        `set role service_role; select public.claim_document_scan_jobs(1,${quote(runId)});`);
      expect(queue.jobs).toHaveLength(1);
      expect(queue.jobs[0]).toMatchObject({ documentVersionId: version.versionId, expectedSha256Hex: checksum });
      const clean = read<{ uploadStatus: string }>(`set role service_role; select public.complete_document_scan_attempt(
        ${quote(queue.jobs[0].documentScanJobId)},${quote(runId)},'clean',${quote(checksum)},'connected_fixture',${quote(nonce)});`);
      expect(clean.uploadStatus).toBe("clean");
      await operator.reload();
      await operator.getByLabel("Scanned version", { exact: true }).selectOption(version.versionId);
      await operator.getByRole("button", { name: "Attach evidence", exact: true }).click();
      const pinned = operator.getByRole("link", { name: `${evidenceTitle} · version 1`, exact: true });
      await expect(pinned).toHaveAttribute("href", downloadPath);
      const downloaded = await operator.request.get(downloadPath);
      expect(downloaded.status()).toBe(200);
      expect(createHash("sha256").update(await downloaded.body()).digest("hex")).toBe(checksum);
      return { ...version, downloadPath };
    });

    await test.step("recover the exact finalized inspection after a committed response is lost on mobile", async () => {
      await operator.setViewportSize({ width: 320, height: 740 });
      const finalize = operator.getByRole("button", { name: "Finalize inspection", exact: true });
      const inspectionActionUrl = (url: URL) => url.origin === baseURL && url.pathname === inspectionPath;
      const isInspectionAction = (request: Request) => request.method() === "POST" && request.headers()["next-action"]
        && inspectionActionUrl(new URL(request.url()));
      const readFinalization = () => read<{ inspection: { id: string; version: number; finalizedAt: string }; finalizedBy: string;
        checklist: unknown; audits: number; events: number; receipts: number; evidence: unknown }>(
        `begin read only; select jsonb_build_object(
          'inspection',jsonb_build_object('id',i.id,'version',i.version,'finalizedAt',i.finalized_at),
          'finalizedBy',i.finalized_by,'checklist',i.checklist,
          'audits',(select count(*) from audit.audit_events a where a.organization_id=i.organization_id and a.resource_id=i.id
            and a.action_code='tenancy.condition_inspection_finalized'),
          'events',(select count(*) from private.outbox_events e where e.organization_id=i.organization_id and e.aggregate_id=i.id
            and e.event_type='tenancy.condition_inspection_finalized'),
          'receipts',(select count(*) from private.idempotency_records r where r.organization_id=i.organization_id and r.resource_id=i.id
            and r.route='SaveTenancyConditionInspection' and r.state='completed' and r.response_body->>'version'=i.version::text),
          'evidence',(select jsonb_agg(jsonb_build_object('versionId',d.evidence_version_id,'sha256',d.evidence_sha256)
            order by d.evidence_version_id) from private.condition_inspection_evidence d where d.inspection_id=i.id)
        ) from private.tenancy_condition_inspections i where i.organization_id=${org} and i.tenancy_id=${tenancy} and i.id=${inspection}; commit;`);
      let intercepted = false;
      let submitted: Awaited<ReturnType<typeof inspectionSubmission>> | undefined;
      let committed: ReturnType<typeof readFinalization> | undefined;
      const loseFirstResponse = async (route: Route) => {
        if (intercepted || !isInspectionAction(route.request())) return route.fallback();
        intercepted = true;
        try {
          submitted = await inspectionSubmission(route.request());
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(response.status()).toBe(200);
          committed = readFinalization();
          expect(committed).toMatchObject({ inspection: { id: inspectionId, version: 2, finalizedAt: expect.any(String) },
            finalizedBy: admin.id, checklist: [{ label: finding, condition: "needs_attention", notes: "" }],
            audits: 1, events: 1, receipts: 1, evidence: [{ versionId: evidence.versionId, sha256: checksum }] });
        } finally {
          await route.abort("connectionreset");
        }
      };
      await operator.route(inspectionActionUrl, loseFirstResponse);
      const retry = operator.getByRole("button", { name: "Retry same inspection save", exact: true });
      try {
        await finalize.click();
        await expect(operator.getByRole("alert").filter({ hasText: "The inspection save could not be confirmed." })).toBeVisible();
        await expect(retry).toBeFocused();
        await expect(operator.getByRole("link", { name: "Check saved inspection", exact: true })).toHaveAttribute("href", reportPath);
        await expect(operator.getByLabel("Room or item")).toHaveValue(finding);
        await expect(operator.getByLabel("Room or item")).toBeDisabled();
        await expect(finalize).toBeDisabled();
      } finally {
        await operator.unroute(inspectionActionUrl, loseFirstResponse);
      }

      if (!submitted || !committed) throw new Error("The inspection did not commit before its response was lost.");
      const replayResponse = operator.waitForResponse((response) => Boolean(isInspectionAction(response.request())));
      await retry.click();
      const replay = await replayResponse;
      expect(replay.status()).toBe(200);
      expect(await inspectionSubmission(replay.request())).toEqual(submitted);
      await expect(finalize).toHaveCount(0);
      await expect(operator.getByRole("link", { name: `${evidenceTitle} · version 1`, exact: true })).toHaveAttribute("href", evidence.downloadPath);
      expect(readFinalization()).toEqual(committed);
      await testInfo.attach("inspection-finalization-recovery", { contentType: "application/json", body: JSON.stringify({
        inspectionId, version: committed.inspection.version, evidenceVersionId: evidence.versionId, audits: committed.audits,
        events: committed.events, receipts: committed.receipts, exactSubmissionReplay: true,
      }) });
      await operator.setViewportSize({ width: 1024, height: 900 });
    });

    await test.step("compare the finalized move-out to the preserved move-in notes and recipient response", async () => {
      const current = operator.getByRole("heading", { name: "Move-out inspection", exact: true }).locator("..");
      await expect(current.getByText(finding, { exact: true })).toBeVisible();
      await expect(current.getByText("Needs attention", { exact: true })).toBeVisible();
      const comparison = operator.locator("details").filter({ has: operator.getByText(comparisonLabel, { exact: true }) });
      const pinned = operator.getByRole("link", { name: `${evidenceTitle} · version 1`, exact: true });
      await expect(pinned).toHaveAttribute("href", evidence.downloadPath);
      await expect(operator).toHaveURL(reportPath);
      expect(readPrevious(inspectionId)).toMatchObject({ id: moveIn.inspectionId });

      const readComparisonInputs = () => ({
        current: readInspection(inspectionId), prior: readInspection(moveIn.inspectionId),
        linkedEvidence: read<Record<string, unknown>[]>(`select coalesce(jsonb_agg(to_jsonb(e) order by e.evidence_version_id), '[]'::jsonb)
          from private.condition_inspection_evidence e join private.tenancy_condition_inspections i on i.id=e.inspection_id
          where i.organization_id=${org} and i.tenancy_id=${tenancy} and i.id=${inspection};`),
      });
      const originalInputs = readComparisonInputs();
      expect(originalInputs.linkedEvidence).toEqual([expect.objectContaining({ evidence_version_id: evidence.versionId, evidence_sha256: checksum })]);

      type FunctionGrant = { grantee: string; grantor: string; privilege: string; grantable: boolean };
      const signature = `public.${comparisonRoutine}(uuid,uuid,uuid)`;
      const access = () => read<{ owner: string; canExecute: boolean; grants: FunctionGrant[] }>(`
        select jsonb_build_object('owner', pg_get_userbyid(p.proowner),
          'canExecute', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
          'grants', coalesce((select jsonb_agg(jsonb_build_object(
            'grantee', case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
            'grantor', pg_get_userbyid(a.grantor), 'privilege', a.privilege_type, 'grantable', a.is_grantable)
            order by a.grantee, a.grantor, a.privilege_type, a.is_grantable)
            from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a), '[]'::jsonb))
        from pg_proc p where p.oid=${quote(signature)}::regprocedure;`);
      const originalAccess = access();
      const isAuthenticatedExecute = (grant: FunctionGrant) => grant.grantee === "authenticated" && grant.privilege === "EXECUTE";
      const held = originalAccess.grants.filter(isAuthenticatedExecute);
      expect(originalAccess.canExecute).toBe(true);
      expect(held).toHaveLength(1);
      expect(held[0].grantor).toBe(originalAccess.owner);
      const grantor = `"${held[0].grantor.replaceAll('"', '""')}"`;
      const changeAccess = (statement: string) => read<number>(`begin; set local role ${grantor}; ${statement}; commit; select 1;`);
      const comparisonViewport = { width: 390, height: 844 };
      await operator.setViewportSize(comparisonViewport);
      try {
        changeAccess(`revoke execute on function ${signature} from authenticated restrict`);
        expect(access()).toEqual({ ...originalAccess, canExecute: false, grants: originalAccess.grants.filter(grant => !isAuthenticatedExecute(grant)) });
        expect(() => readPrevious(inspectionId)).toThrow(`permission denied for function ${comparisonRoutine}`);
        await operator.reload();
        await expect(comparisonUnavailable).toBeVisible();
        await expect(operator.getByRole("region", { name: unavailableLabel, exact: true }).getByRole("alert")).toBeVisible();
        await expect(retryComparison).toBeVisible();
        await expect(current.getByText("Needs attention", { exact: true })).toBeVisible();
        await expect(pinned).toBeVisible();
        await expect(pinned).toHaveAttribute("href", evidence.downloadPath);
        await expect(comparison).toHaveCount(0);
        await expect(operator.getByText(moveInObservations.report, { exact: true })).toHaveCount(0);
      } finally {
        changeAccess(`grant execute on function ${signature} to authenticated${held[0].grantable ? " with grant option" : ""}`);
        expect(access()).toEqual(originalAccess);
      }
      const [retryRequest] = await Promise.all([
        operator.waitForRequest((request) => {
          const url = new URL(request.url());
          return request.isNavigationRequest() && request.method() === "GET" && url.origin === baseURL
            && `${url.pathname}${url.search}` === reportPath && !url.hash;
        }),
        retryComparison.press("Enter"),
      ]);
      await expect(operator).toHaveURL(reportPath);
      await expect(comparisonUnavailable).toHaveCount(0);
      await expect(retryComparison).toHaveCount(0);
      await expect(current.getByText("Needs attention", { exact: true })).toBeVisible();
      await expect(pinned).toBeVisible();
      await expect(pinned).toHaveAttribute("href", evidence.downloadPath);
      await operator.setViewportSize({ width: 1024, height: 900 });
      await comparison.locator("summary").click();
      for (const text of [finding, "Worn", moveInObservations.item, moveInObservations.report]) {
        await expect(comparison.getByText(text, { exact: true })).toBeVisible();
      }
      const earlier = comparison.getByRole("link", { name: `Move-in · ${moveInOn}`, exact: true });
      await expect(earlier).toHaveAttribute("href", moveIn.reportPath);
      expect(readComparisonInputs()).toEqual(originalInputs);
      await testInfo.attach("inspection comparison recovery", { contentType: "application/json", body: JSON.stringify({
        tenancyId, inspectionId, previousInspectionId: moveIn.inspectionId, evidenceVersionId: evidence.versionId,
        viewportWidth: comparisonViewport.width, retryMethod: retryRequest.method(), retryPath: reportPath,
        originalGrantRestored: true, currentInspectionAndEvidenceVisible: true,
        priorHiddenDuringError: true, noPriorStayedQuiet: true, draftStayedQuiet: true, inspectionAndEvidenceUnchanged: true,
      }) });
      await earlier.click();
      await expect(operator).toHaveURL(moveIn.reportPath);
      await expect(operator.getByRole("heading", { name: "Move-in inspection", exact: true })).toBeVisible();
      await expect(operator.getByText(moveInObservations.disagreement, { exact: true })).toBeVisible();
      await expect(operator.getByRole("button", { name: "Finalize inspection", exact: true })).toHaveCount(0);
      expect(readInspection(moveIn.inspectionId)).toEqual(moveIn.original);

      await Promise.all([primary.goto(moveIn.deliveredPath), secondary.goto(residentReport(moveIn.deliveryId))]);
      for (const text of [moveInObservations.item, moveInObservations.report, moveInObservations.disagreement]) {
        await expect(primary.getByText(text, { exact: true })).toBeVisible();
        await expect(secondary.getByText(text, { exact: true })).toHaveCount(0);
      }
      await expect(primary.getByText("Desacuerdo registrado", { exact: true })).toBeVisible();
      await expect(primary.getByRole("button", { name: "Registrar desacuerdo", exact: true })).toHaveCount(0);
      await expect(secondary.getByText("This inspection is unavailable.", { exact: true })).toBeVisible();
      await operator.goto(reportPath);
      await testInfo.attach("move-in-disagreement-comparison", { contentType: "application/json", body: JSON.stringify({
        tenancyId, moveInInspectionId: moveIn.inspectionId, moveInOn, moveInDeliveryId: moveIn.deliveryId, moveOutInspectionId: inspectionId,
        originalRecordsSha256: createHash("sha256").update(JSON.stringify(moveIn.original)).digest("hex"),
        reportAndResponseUnchanged: true, otherResidentDenied: true,
      }) });
    });

    const deliveries = await test.step("share one finalized report with two named residents and record separate responses", async () => {
      for (const [label, expectedCount] of [["Fixture Resident", 1], ["Avery Resident", 2]] as const) {
        await operator.getByLabel("Recipient", { exact: true }).selectOption({ label });
        await operator.getByRole("button", { name: "Share report", exact: true }).click();
        await expect(operator.getByText("Awaiting response", { exact: true })).toHaveCount(expectedCount);
      }
      const rows = read<Record<string, string>>(`select jsonb_object_agg(recipient_user_id,id) from private.condition_inspection_deliveries
        where inspection_id=${inspection};`);
      expect(Object.keys(rows).sort()).toEqual([resident.id, coResident.id].sort());
      expect(rows[resident.id]).not.toBe(rows[coResident.id]);
      const primaryReport = residentReport(rows[resident.id], true);
      const secondaryReport = residentReport(rows[coResident.id], true);
      await secondary.goto(residentReport(rows[resident.id]));
      await expect(secondary.getByText("This inspection is unavailable.", { exact: true })).toBeVisible();
      await expect(secondary.getByRole("button", { name: "Record disagreement", exact: true })).toHaveCount(0);
      await Promise.all([primary.goto(primaryReport), secondary.goto(secondaryReport)]);
      for (const page of [primary, secondary]) await expect(page.getByText(finding, { exact: true })).toBeVisible();
      await primary.getByLabel("Comentario", { exact: true }).fill(comments.disagreed);
      await primary.getByRole("button", { name: "Registrar desacuerdo", exact: true }).click();
      await expect(primary.getByText("Desacuerdo registrado", { exact: true })).toBeVisible();
      await secondary.getByLabel("Comentario", { exact: true }).fill(comments.acknowledged);
      await secondary.getByRole("button", { name: "Confirmar recepción", exact: true }).click();
      await expect(secondary.getByText("Recepción confirmada", { exact: true })).toBeVisible();
      await expect(secondary.getByText(comments.acknowledged, { exact: true })).toBeVisible();
      await secondary.goto(residentReport(rows[coResident.id]));
      await expect(secondary.getByText("Receipt acknowledged", { exact: true })).toBeVisible();
      await expect(secondary.getByText(comments.disagreed, { exact: true })).toHaveCount(0);
      expect((await primary.request.get(evidence.downloadPath)).status()).toBe(404);
      expect((await secondary.request.get(evidence.downloadPath)).status()).toBe(404);
      return rows;
    });

    await test.step("open the exact repair from the finding without copying either resident response", async () => {
      await operator.reload();
      await expect(operator.getByText(comments.disagreed, { exact: true })).toBeVisible();
      await expect(operator.getByText(comments.acknowledged, { exact: true })).toBeVisible();
      const originalReport = readInspection(inspectionId);
      type RepairCommit = {
        requests: { requestId: string; item: number; unitId: string; tenancyId: string | null; title: string; description: string; actorId: string }[];
        audits: { requestId: string; actorId: string; correlationId: string; evidence: object }[];
        events: { requestId: string; correlationId: string; payload: object }[];
        workspaceRequests: number;
      };
      const repairCommit = () => read<RepairCommit>(`select jsonb_build_object(
        'requests',coalesce((select jsonb_agg(jsonb_build_object('requestId',r.maintenance_request_id,'item',r.item_index,
          'unitId',m.unit_id,'tenancyId',m.tenancy_id,'title',m.title,'description',m.description,'actorId',r.submitted_by) order by m.id)
          from private.condition_inspection_repairs r join public.maintenance_requests m on m.id=r.maintenance_request_id
          where r.inspection_id=i.id and m.organization_id=i.organization_id),'[]'::jsonb),
        'audits',coalesce((select jsonb_agg(jsonb_build_object('requestId',a.resource_id,'actorId',a.actor_user_id,
          'correlationId',a.correlation_id,'evidence',a.after_data) order by a.id)
          from audit.audit_events a where a.organization_id=i.organization_id and a.action_code='condition_inspection.repair_requested'
          and a.after_data->>'inspectionId'=i.id::text),'[]'::jsonb),
        'events',coalesce((select jsonb_agg(jsonb_build_object('requestId',o.aggregate_id,'correlationId',o.correlation_id,
          'payload',o.payload) order by o.id)
          from private.outbox_events o join private.condition_inspection_repairs r on r.maintenance_request_id=o.aggregate_id
          where o.organization_id=i.organization_id and o.event_type='condition_inspection.repair_requested'
          and r.inspection_id=i.id),'[]'::jsonb),
        'workspaceRequests',(select count(*) from public.maintenance_requests m where m.organization_id=i.organization_id))
        from private.tenancy_condition_inspections i where i.organization_id=${org} and i.tenancy_id=${tenancy} and i.id=${inspection};`);
      const before = repairCommit();
      expect(before).toEqual({ requests: [], audits: [], events: [], workspaceRequests: before.workspaceRequests });
      const unitId = read<string>(`select to_json(unit_id) from public.tenancies where organization_id=${org} and id=${tenancy};`);
      const organizationId = org.slice(1, -1);
      const repairFinding = operator.getByLabel("Finding", { exact: true });
      const title = operator.getByLabel("Title", { exact: true });
      const instructions = operator.getByLabel("Repair instructions", { exact: true });
      const create = operator.getByRole("button", { name: "Create maintenance request", exact: true });
      const retryRepair = operator.getByRole("button", { name: "Retry same repair request", exact: true });
      const repairActionUrl = (url: URL) => url.origin === baseURL && url.pathname === inspectionPath
        && url.searchParams.get("inspection") === inspectionId;
      const wireAttempts: { action: string; fields: Record<string, string> }[] = [];
      const expectedFields = { organizationId, expectedActorId: admin.id, tenancyId, inspectionId, itemIndex: "0",
        title: repairTitle, description: repairInstructions };
      let committed: RepairCommit | undefined;
      const loseCommittedRepair = async (route: Route) => {
        const request = route.request();
        const action = request.headers()["next-action"];
        if (request.method() !== "POST" || !action) return route.fallback();
        const fields = await submittedNextActionFields(request);
        wireAttempts.push({ action, fields });
        expect(fields).toEqual(expectedFields);
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.status()).toBe(200);
        if (wireAttempts.length === 1) {
          try {
            committed = repairCommit();
            expect(committed.requests).toEqual([{ requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), item: 0,
              unitId, tenancyId: null, title: repairTitle, description: repairInstructions, actorId: admin.id }]);
          } finally {
            await route.abort("connectionreset");
          }
        } else {
          await route.fulfill({ response });
        }
      };
      await operator.route(repairActionUrl, loseCommittedRepair);
      try {
        await repairFinding.selectOption({ label: finding });
        await title.fill(repairTitle);
        await instructions.fill(repairInstructions);
        await create.click();
        await expect(operator.getByText("The repair request could not be confirmed. Retry the same request.", { exact: true })).toBeVisible();
        await expect(retryRepair).toBeFocused();
        await expect(repairFinding).toHaveValue("0");
        await expect(title).toHaveValue(repairTitle);
        await expect(instructions).toHaveValue(repairInstructions);
        for (const control of [repairFinding, title, instructions, create]) await expect(control).toBeDisabled();
        await expect(operator.getByText("Maintenance request created.", { exact: true })).toHaveCount(0);
        await retryRepair.click();
        await expect(operator.getByText("Maintenance request created.", { exact: true })).toBeVisible();
        expect(wireAttempts).toEqual([wireAttempts[0], wireAttempts[0]]);
      } finally {
        await operator.unroute(repairActionUrl, loseCommittedRepair);
      }
      const persisted = repairCommit();
      expect(persisted).toEqual(committed);
      expect(persisted.workspaceRequests - before.workspaceRequests).toBe(1);
      const requestId = persisted.requests[0].requestId;
      expect(persisted.audits).toEqual([{ requestId, actorId: admin.id, correlationId: requestId, evidence: { inspectionId, itemIndex: 0 } }]);
      expect(persisted.events).toEqual([{ requestId, correlationId: requestId, payload: { requestId } }]);
      const repair = operator.getByRole("link", { name: new RegExp(`^${finding} · MR-`) });
      await expect(repair).toBeVisible();
      const repairPath = `/app/maintenance/${requestId}`;
      await expect(repair).toHaveAttribute("href", repairPath);
      await expect(repairFinding).toHaveCount(0);
      await repair.click();
      await expect(operator).toHaveURL(repairPath);
      await expect(operator.getByRole("heading", { name: repairTitle, exact: true })).toBeVisible();
      await expect(operator.getByText(repairInstructions, { exact: true })).toBeVisible();
      await expect(operator.getByText(comments.disagreed, { exact: true })).toHaveCount(0);
      await expect(operator.getByText(comments.acknowledged, { exact: true })).toHaveCount(0);
      expect(readInspection(inspectionId)).toEqual(originalReport);
      await testInfo.attach("inspection repair replay", { contentType: "application/json", body: JSON.stringify({
        organizationId, tenancyId, inspectionId, unitId, requestId, actorId: admin.id, itemIndex: 0,
        attempts: wireAttempts.length, matchedSubmittedFields: true, committedBeforeResponseLoss: true,
        repairRows: persisted.requests.length, repairAudit: persisted.audits.length, repairOutbox: persisted.events.length,
        originalReportUnchanged: true, exactMaintenanceLink: true, linkedFindingUnselectable: true,
      }) });
    });

    const privateReference = `fixture-deposit-${nonce}`;
    const deposit = await test.step("record the external deduction with the pinned image and deliver only the intended notice", async () => {
      await operator.goto(closeoutPath);
      await operator.getByLabel("Amount (USD)", { exact: true }).fill("100.00");
      await saveDeposit(1);
      await operator.getByRole("combobox", { name: "Entry type", exact: true }).selectOption("receipt");
      await operator.getByLabel("Amount (USD)", { exact: true }).fill("100.00");
      await operator.getByLabel("External evidence reference", { exact: true }).fill(`${privateReference}-receipt`);
      await operator.getByLabel("External custodian or custody record", { exact: true }).fill(`${privateReference}-custodian`);
      await operator.getByLabel("I confirm that this activity already occurred outside Crecy.").check();
      const receiptId = await saveDeposit(2);

      await operator.getByRole("combobox", { name: "Entry type", exact: true }).selectOption("deduction");
      await operator.getByLabel("Amount (USD)", { exact: true }).fill("25.00");
      await operator.getByRole("combobox", { name: "Source receipt", exact: true }).selectOption(receiptId);
      await operator.getByLabel("External evidence reference", { exact: true }).fill(`${privateReference}-deduction`);
      await operator.getByLabel("Disposition details", { exact: true }).fill(`${privateReference}-recorded-disposition`);
      await operator.getByRole("combobox", { name: "Evidence document version", exact: true }).selectOption(evidence.versionId);
      await operator.getByLabel("Notice reference", { exact: true }).fill(`${privateReference}-notice`);
      await operator.getByLabel("Approval reference", { exact: true }).fill(`${privateReference}-approval`);
      await operator.getByLabel("I confirm that this activity already occurred outside Crecy.").check();
      const deductionId = await saveDeposit(3);

      await operator.goto(reportPath);
      await operator.getByLabel("Resident", { exact: true }).selectOption({ label: "Fixture Resident" });
      await operator.getByLabel("Deposit entry", { exact: true }).selectOption(deductionId);
      await operator.getByLabel("Explanation for the resident").fill(notice);
      await operator.getByRole("button", { name: "Share deposit notice", exact: true }).click();
      await expect(operator.getByText("Deposit notice shared in the resident portal.", { exact: true })).toBeVisible();
      await Promise.all([primary.reload(), secondary.reload()]);
      await expect(primary.getByText(notice, { exact: true })).toBeVisible();
      await expect(primary.getByRole("heading", { name: "Avisos del depósito", exact: true })).toBeVisible();
      await expect(primary.getByText(`Deducción externa · ${dateLabel(localDate)} · ${amountLabel(25)}`, { exact: true })).toBeVisible();
      await expect(primary.getByText("Desacuerdo registrado", { exact: true })).toBeVisible();
      await expect(secondary.getByText("Receipt acknowledged", { exact: true })).toBeVisible();
      await expect(secondary.getByRole("heading", { name: "Deposit notices", exact: true })).toHaveCount(0);
      for (const page of [primary, secondary]) {
        const rendered = await page.content();
        for (const privateValue of [privateReference, evidence.versionId, evidence.documentId, deductionId, evidenceTitle]) {
          expect(rendered.includes(privateValue)).toBe(false);
        }
      }

      const trace = read<Record<string, unknown>>(`select jsonb_build_object('versionId',x.evidence_version_id,'checksum',x.evidence_sha256,
        'deductionEvidence',e.evidence_version_id,'deductionKind',e.kind,'deductionAmount',e.amount_minor,
        'deliveryId',n.delivery_id,'primaryDecision',p.decision,'secondaryDecision',s.decision,
        'noticeCount',(select count(*) from private.inspection_deposit_notices where entry_id=e.id))
        from private.condition_inspection_evidence x join private.tenancy_deposit_entries e on e.id=${quote(deductionId)}
        join private.inspection_deposit_notices n on n.entry_id=e.id
        join private.condition_inspection_responses p on p.delivery_id=${quote(deliveries[resident.id])}
        join private.condition_inspection_responses s on s.delivery_id=${quote(deliveries[coResident.id])} where x.inspection_id=${inspection};`);
      expect(trace).toEqual({ versionId: evidence.versionId, checksum, deductionEvidence: evidence.versionId, deductionKind: "deduction",
        deductionAmount: 2500, deliveryId: deliveries[resident.id], primaryDecision: "disagreed", secondaryDecision: "acknowledged", noticeCount: 1 });
      await expect.poll(() => primary.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      await primary.screenshot({ path: testInfo.outputPath("390px-inspection-disagreement-notice.png"), fullPage: true });
      return { receiptId, deductionId };
    });

    const refundId = await test.step("record the remainder refund after handback and share it with the exact former resident", async () => {
      const refundNotice = "The external deposit register records a $75 refund of the remaining deposit.";
      const originalEntries = depositEntries();
      expect(originalEntries).toHaveLength(3);

      await operator.goto(closeoutPath);
      await operator.getByLabel("Actual handback date").fill(localDate);
      await operator.getByRole("checkbox", { name: "I confirm the household has returned possession on the date above." }).check();
      const handbackResponse = post(operator, `/api/v1/tenancies/${tenancyId}/closeout`);
      await operator.getByRole("button", { name: "Record handback", exact: true }).click();
      const handback = await handbackResponse;
      expect(handback.status(), await handback.text()).toBe(200);
      expect(await handback.json()).toMatchObject({ tenancyId, state: "returned", returnedOn: localDate });
      await expect(operator.getByText("Possession returned", { exact: true }).first()).toBeVisible();

      const register = operator.locator("#tenancy-deposit");
      const held = register.getByText("Still held externally", { exact: true }).locator("..").locator("dd");
      await expect(held).toHaveText("$75.00");
      await register.getByRole("combobox", { name: "Entry type", exact: true }).selectOption("refund");
      await register.getByRole("combobox", { name: "Source receipt", exact: true }).selectOption(deposit.receiptId);
      await register.getByLabel("Amount (USD)", { exact: true }).fill("75.00");
      await register.getByLabel("External activity date", { exact: true }).fill(localDate);
      await register.getByLabel("External evidence reference", { exact: true }).fill(`${privateReference}-refund`);
      await register.getByLabel("I confirm that this activity already occurred outside Crecy.").check();
      const refundId = await saveDeposit(4);
      await expect(held).toHaveText("$0.00");
      const originalDeductionEvidence = register.getByRole("link", { name: `${evidenceTitle} · version 1`, exact: true });
      await expect(originalDeductionEvidence).toHaveAttribute("href", evidence.downloadPath);
      const pinnedBytes = await operator.request.get(evidence.downloadPath);
      expect(pinnedBytes.status()).toBe(200);
      expect(createHash("sha256").update(await pinnedBytes.body()).digest("hex")).toBe(checksum);
      const afterRefund = depositEntries();
      expect(afterRefund).toHaveLength(4);
      expect(afterRefund.slice(0, 3)).toEqual(originalEntries);
      expect(afterRefund[3]).toMatchObject({ id: refundId, kind: "refund", target_id: deposit.receiptId,
        amount_minor: 7500, currency_code: "USD", effective_on: localDate });

      await operator.goto(reportPath);
      await expect(operator.getByRole("link", { name: `${evidenceTitle} · version 1`, exact: true })).toHaveAttribute("href", evidence.downloadPath);
      await operator.getByLabel("Resident", { exact: true }).selectOption({ label: "Fixture Resident" });
      await operator.getByLabel("Deposit entry", { exact: true }).selectOption(refundId);
      await operator.getByLabel("Explanation for the resident").fill(refundNotice);
      await operator.getByRole("button", { name: "Share deposit notice", exact: true }).click();
      await expect(operator.getByText("Deposit notice shared in the resident portal.", { exact: true })).toBeVisible();

      await Promise.all([primary.goto(spanishRegister), secondary.reload()]);
      await primary.getByRole("link", { name: `Salida · ${dateLabel(localDate)}`, exact: true }).click();
      await expect(primary).toHaveURL(residentReport(deliveries[resident.id], true));
      await expect(primary.getByRole("heading", { name: "Inspección de salida", exact: true })).toBeVisible();
      await expect(primary.getByText(notice, { exact: true })).toBeVisible();
      await expect(primary.getByText(refundNotice, { exact: true })).toBeVisible();
      await expect(primary.getByText(`Reembolso externo · ${dateLabel(localDate)} · ${amountLabel(75)}`, { exact: true })).toBeVisible();
      await expect(primary.getByText("Desacuerdo registrado", { exact: true })).toBeVisible();
      await expect(secondary.getByText("Receipt acknowledged", { exact: true })).toBeVisible();
      await expect(secondary.getByRole("heading", { name: "Deposit notices", exact: true })).toHaveCount(0);
      for (const page of [primary, secondary]) {
        const html = await page.content();
        for (const privateValue of [privateReference, deposit.receiptId, deposit.deductionId, refundId, evidence.versionId]) {
          expect(html.includes(privateValue)).toBe(false);
        }
      }
      await secondary.goto(`${residentPath}?inspection=${deliveries[resident.id]}`);
      await expect(secondary.getByText("This inspection is unavailable.", { exact: true })).toBeVisible();
      await expect(secondary.getByText(refundNotice, { exact: true })).toHaveCount(0);

      const trace = read<Record<string, unknown>>(`select jsonb_build_object(
        'tenancyStatus',t.status,'returnedOn',c.returned_on,'refundRecordedAfterHandback',e.recorded_at>=c.updated_at,
        'refundNoticeRecipient',(select n.delivery_id from private.inspection_deposit_notices n where n.entry_id=e.id),
        'refundAudit',(select count(*) from audit.audit_events a where a.organization_id=${org} and a.resource_id=e.id
          and a.action_code='tenancy.deposit_disposition_recorded'),
        'noticeOutbox',(select count(*) from private.outbox_events o where o.organization_id=${org} and o.aggregate_id=e.id
          and o.event_type='tenancy.deposit_notice_shared'))
        from public.tenancies t join private.tenancy_closeouts c on c.organization_id=t.organization_id and c.tenancy_id=t.id
        join private.tenancy_deposit_entries e on e.organization_id=t.organization_id and e.tenancy_id=t.id and e.id=${quote(refundId)}
        where t.organization_id=${org} and t.id=${tenancy};`);
      expect(trace).toEqual({ tenancyStatus: "closed", returnedOn: localDate, refundRecordedAfterHandback: true,
        refundNoticeRecipient: deliveries[resident.id], refundAudit: 1, noticeOutbox: 1 });
      await testInfo.attach("former resident external deposit refund", { body: JSON.stringify({ ...trace, refundMinor: 7500,
        remainingHeldMinor: 0, priorEntriesPreserved: true, otherRecipientDenied: true, originalDeductionEvidenceVerified: true }),
      contentType: "application/json" });
      return refundId;
    });

    await test.step("recover the exact committed deduction correction and share the linked notice privately", async () => {
      const correctionDetail = "Correct the original deduction after reviewing the recorded condition evidence.";
      const correctionNotice = "The recorded $25 deduction was corrected. The register now shows $25 still held externally.";
      const recipientDeliveryId = deliveries[resident.id];
      const originalEntries = depositEntries();
      expect(originalEntries).toHaveLength(4);
      const noticeRecord = (entryId: string) => read<{ id: string; delivery_id: string }>(`select to_jsonb(n)
        from private.inspection_deposit_notices n join private.condition_inspection_deliveries d on d.id=n.delivery_id
        where d.inspection_id=${inspection} and n.entry_id=${quote(entryId)} and n.delivery_id=${quote(recipientDeliveryId)};`);
      const originalNotice = noticeRecord(deposit.deductionId);
      const ledgerFootprint = () => read<string>(`select to_json(encode(sha256(convert_to(jsonb_build_array(
        (select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}),
        (select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
        (select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.organization_id=${org}),
        (select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_attempts a where a.organization_id=${org}),
        (select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a where a.organization_id=${org})
        )::text,'UTF8')),'hex'));`);
      const originalLedger = ledgerFootprint();
      await operator.goto(closeoutPath);
      const register = operator.locator("#tenancy-deposit");
      const held = register.getByText("Still held externally", { exact: true }).locator("..").locator("dd");
      await expect(held).toHaveText("$0.00");
      await register.getByRole("combobox", { name: "Entry type", exact: true }).selectOption("correction");
      const selectedEntry = register.getByRole("combobox", { name: "Entry to correct", exact: true });
      await selectedEntry.selectOption(deposit.deductionId);
      const reason = register.getByRole("textbox", { name: "Correction reason", exact: true });
      await reason.fill(correctionDetail);

      const depositEndpoint = (url: URL) => url.origin === baseURL && url.pathname === depositPath;
      type Receipt = { tenancyId: string; entryId: string; version: number };
      const attempts: { body: string | null; actorId: string | undefined; receipt: Receipt; receiptKey: string | null; status: number }[] = [];
      const interceptCorrection = async (route: Route) => {
        const request = route.request();
        if (request.method() !== "POST") return route.continue();
        const response = await route.fetch({ maxRetries: 0 });
        attempts.push({ body: request.postData(), actorId: request.headers()["x-crecy-expected-actor"],
          receipt: await response.json() as Receipt, receiptKey: response.headers()["x-crecy-deposit-operation-key"] ?? null, status: response.status() });
        if (attempts.length === 1) await route.fulfill({ status: 502, json: { error: "Synthetic gateway interruption after commit" } });
        else await route.fulfill({ response });
      };
      await operator.route(depositEndpoint, interceptCorrection);
      await register.getByRole("button", { name: "Save correction", exact: true }).click();
      await expect(register.getByText("The result could not be confirmed. Retry the same request.", { exact: true })).toBeVisible();
      await expect(register.getByRole("link", { name: "Check deposit register", exact: true })).toHaveAttribute("href", `${closeoutPath}#tenancy-deposit`);
      await expect(selectedEntry).toBeDisabled();
      await expect(selectedEntry).toHaveValue(deposit.deductionId);
      await expect(reason).toBeDisabled();
      await expect(reason).toHaveValue(correctionDetail);
      expect(attempts).toHaveLength(1);
      const first = attempts[0];
      const submitted = JSON.parse(first.body!);
      const organizationId = org.slice(1, -1);
      expect(submitted).toEqual({ organizationId, operationKey: expect.stringMatching(/^[0-9a-f-]{36}$/), expectedVersion: 4,
        entry: { kind: "correction", targetId: deposit.deductionId, detail: correctionDetail } });
      expect(first).toMatchObject({ actorId: admin.id, receiptKey: submitted.operationKey, status: 200,
        receipt: { tenancyId, entryId: expect.stringMatching(/^[0-9a-f-]{36}$/), version: 5 } });

      const correctionId = first.receipt.entryId;
      type CorrectionEffects = { audits: { actor: string; correlation: string; evidence: object }[];
        outbox: { correlation: string; payload: object }[]; notices: number };
      const correctionEffects = () => read<CorrectionEffects>(`select jsonb_build_object(
        'audits',(select jsonb_agg(jsonb_build_object('actor',a.actor_user_id,'correlation',a.correlation_id,'evidence',a.after_data) order by a.id)
          from audit.audit_events a where a.organization_id=${org} and a.resource_id=${quote(correctionId)} and a.action_code='tenancy.deposit_entry_corrected'),
        'outbox',(select jsonb_agg(jsonb_build_object('correlation',o.correlation_id,'payload',o.payload) order by o.id)
          from private.outbox_events o where o.organization_id=${org} and o.aggregate_id=${quote(correctionId)} and o.event_type='tenancy.deposit_entry_corrected'),
        'notices',(select count(*) from private.inspection_deposit_notices n where n.entry_id=${quote(correctionId)}));`);
      const posted = depositEntries();
      expect(posted).toHaveLength(5);
      expect(posted.slice(0, 4)).toEqual(originalEntries);
      expect(posted[4]).toMatchObject({ id: correctionId, kind: "correction", target_id: deposit.deductionId, version: 5,
        actor_user_id: admin.id, operation_key: submitted.operationKey, amount_minor: 0, currency_code: "USD", detail: correctionDetail });
      const effects = correctionEffects();
      expect(effects.audits).toEqual([{ actor: admin.id, correlation: expect.stringMatching(/^[0-9a-f-]{36}$/),
        evidence: { tenancyId, version: 5, kind: "correction", targetId: deposit.deductionId } }]);
      expect(effects.outbox).toEqual([{ correlation: effects.audits[0].correlation, payload: { tenancyId, entryId: correctionId, version: 5 } }]);
      expect(effects.notices).toBe(0);

      await register.getByRole("button", { name: "Retry same request", exact: true }).click();
      await expect(register.getByText("Deposit record saved.", { exact: true })).toBeVisible();
      expect(attempts).toEqual([first, first]);
      await operator.unroute(depositEndpoint, interceptCorrection);
      await expect(held).toHaveText("$25.00");
      const correctedDeduction = register.getByText(`External deduction · ${localDate} · Corrected`, { exact: true }).locator("xpath=ancestor::li");
      await expect(correctedDeduction.getByRole("link", { name: `${evidenceTitle} · version 1`, exact: true })).toHaveAttribute("href", evidence.downloadPath);
      expect(command(admin, `get_tenancy_deposit(${org},${tenancy})`)).toMatchObject({ tenancyId, version: 5,
        receivedMinor: "10000", disposedMinor: "7500", heldMinor: "2500" });
      expect(depositEntries()).toEqual(posted);
      expect(correctionEffects()).toEqual(effects);

      type NoticeCommit = {
        notices: { id: string; delivery_id: string; entry_id: string; explanation: string; shared_by: string; shared_at: string }[];
        audits: { actorId: string; correlationId: string; evidence: object }[];
        events: { correlationId: string; payload: object }[];
      };
      const noticeCommit = () => read<NoticeCommit>(`select jsonb_build_object(
        'notices',coalesce((select jsonb_agg(to_jsonb(n) order by n.id)
          from private.inspection_deposit_notices n where n.entry_id=e.id),'[]'::jsonb),
        'audits',coalesce((select jsonb_agg(jsonb_build_object('actorId',a.actor_user_id,'correlationId',a.correlation_id,
          'evidence',a.after_data) order by a.id)
          from audit.audit_events a where a.organization_id=e.organization_id and a.resource_id=e.id
          and a.action_code='tenancy.deposit_notice_shared'),'[]'::jsonb),
        'events',coalesce((select jsonb_agg(jsonb_build_object('correlationId',o.correlation_id,'payload',o.payload) order by o.id)
          from private.outbox_events o where o.organization_id=e.organization_id and o.aggregate_id=e.id
          and o.event_type='tenancy.deposit_notice_shared'),'[]'::jsonb))
        from private.tenancy_deposit_entries e where e.organization_id=${org} and e.tenancy_id=${tenancy} and e.id=${quote(correctionId)};`);
      expect(noticeCommit()).toEqual({ notices: [], audits: [], events: [] });
      await operator.goto(reportPath);
      const noticeRecipient = operator.getByLabel("Resident", { exact: true });
      const noticeEntry = operator.getByLabel("Deposit entry", { exact: true });
      const explanation = operator.getByLabel("Explanation for the resident", { exact: true });
      const share = operator.getByRole("button", { name: "Share deposit notice", exact: true });
      const retryNotice = operator.getByRole("button", { name: "Retry same notice", exact: true });
      const expectedNoticeFields = { organizationId, expectedActorId: admin.id, tenancyId, inspectionId,
        deliveryId: recipientDeliveryId, entryId: correctionId, explanation: correctionNotice };
      const noticeActionUrl = (url: URL) => url.origin === baseURL && url.pathname === inspectionPath
        && url.searchParams.get("inspection") === inspectionId;
      const noticeRequests: { action: string; fields: Record<string, string> }[] = [];
      let committedNotice: NoticeCommit | undefined;
      const loseCommittedNotice = async (route: Route) => {
        const request = route.request();
        const action = request.headers()["next-action"];
        if (request.method() !== "POST" || !action) return route.fallback();
        const fields = await submittedNextActionFields(request);
        noticeRequests.push({ action, fields });
        expect(fields).toEqual(expectedNoticeFields);
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.status()).toBe(200);
        if (noticeRequests.length === 1) {
          try {
            committedNotice = noticeCommit();
            expect(committedNotice.notices).toEqual([expect.objectContaining({
              id: expect.stringMatching(/^[0-9a-f-]{36}$/), delivery_id: recipientDeliveryId, entry_id: correctionId,
              explanation: correctionNotice, shared_by: admin.id, shared_at: expect.any(String),
            })]);
          } finally {
            await route.abort("connectionreset");
          }
        } else {
          await route.fulfill({ response });
        }
      };
      await operator.route(noticeActionUrl, loseCommittedNotice);
      try {
        await noticeRecipient.selectOption({ label: "Fixture Resident" });
        await noticeEntry.selectOption(correctionId);
        await explanation.fill(correctionNotice);
        await share.click();
        await expect(operator.getByText("The deposit notice could not be confirmed. Retry the same notice.", { exact: true })).toBeVisible();
        await expect(retryNotice).toBeFocused();
        await expect(noticeRecipient).toHaveValue(recipientDeliveryId);
        await expect(noticeEntry).toHaveValue(correctionId);
        await expect(explanation).toHaveValue(correctionNotice);
        for (const control of [noticeRecipient, noticeEntry, explanation, share]) await expect(control).toBeDisabled();
        await expect(operator.getByText("Deposit notice shared in the resident portal.", { exact: true })).toHaveCount(0);
        await retryNotice.click();
        await expect(operator.getByText("Deposit notice shared in the resident portal.", { exact: true })).toBeVisible();
        expect(noticeRequests).toEqual([noticeRequests[0], noticeRequests[0]]);
      } finally {
        await operator.unroute(noticeActionUrl, loseCommittedNotice);
      }
      const persistedNotice = noticeCommit();
      expect(persistedNotice).toEqual(committedNotice);
      const shared = persistedNotice.notices[0];
      expect(persistedNotice.audits).toEqual([{ actorId: admin.id, correlationId: shared.id,
        evidence: { noticeId: shared.id, deliveryId: recipientDeliveryId } }]);
      expect(persistedNotice.events).toEqual([{ correlationId: shared.id, payload: { noticeId: shared.id } }]);
      const afterShare = correctionEffects();
      expect(afterShare).toEqual({ ...effects, notices: 1 });
      expect(noticeRecord(deposit.deductionId)).toEqual(originalNotice);
      await Promise.all([primary.reload(), secondary.goto(`${residentPath}?inspection=${deliveries[coResident.id]}`)]);
      const updatedNotice = primary.locator(`#deposit-notice-${shared.id}`);
      await expect(updatedNotice.getByText(correctionNotice, { exact: true })).toBeVisible();
      const link = updatedNotice.getByRole("link", { name: "Ver el aviso original", exact: true });
      const originalAnchor = `deposit-notice-${originalNotice.id}`;
      await expect(link).toHaveAttribute("href", `#${originalAnchor}`);
      await link.click();
      await expect(primary).toHaveURL(`${residentReport(recipientDeliveryId, true)}#${originalAnchor}`);
      const prior = primary.locator(`#${originalAnchor}`);
      await expect(prior.getByText(notice, { exact: true })).toBeVisible();
      await expect(prior.getByText("Se registró una corrección para este movimiento.", { exact: true })).toBeVisible();
      await expect(secondary.getByText("Receipt acknowledged", { exact: true })).toBeVisible();
      await expect(secondary.getByText(correctionNotice, { exact: true })).toHaveCount(0);
      await secondary.goto(`${residentPath}?inspection=${recipientDeliveryId}#deposit-notice-${shared.id}`);
      await expect(secondary.getByText("This inspection is unavailable.", { exact: true })).toBeVisible();
      await expect(secondary.getByText(correctionNotice, { exact: true })).toHaveCount(0);
      expect(await primary.content()).not.toContain(correctionDetail);
      expect(ledgerFootprint()).toBe(originalLedger);
      expect(depositEntries()).toEqual(posted);

      await testInfo.attach("deposit correction notice replay", { contentType: "application/json", body: JSON.stringify({
        organizationId, tenancyId, inspectionId, entryId: correctionId, recipientDeliveryId, noticeId: shared.id, actorId: admin.id,
        attempts: noticeRequests.length, matchedSubmittedFields: true, committedBeforeResponseLoss: true,
        noticeRows: persistedNotice.notices.length, noticeAudit: persistedNotice.audits.length, noticeOutbox: persistedNotice.events.length,
        financeRowsUnchanged: true, otherRecipientDenied: true,
      }) });
      await testInfo.attach("former resident deposit correction replay", { contentType: "application/json", body: JSON.stringify({
        organizationId, tenancyId, actorId: first.actorId, deductionId: deposit.deductionId, refundId, correctionId,
        operationKey: submitted.operationKey, expectedVersion: submitted.expectedVersion, receiptVersion: first.receipt.version,
        confirmations: attempts.length, identicalRequestAndReceipt: true, correctionRows: posted.length - originalEntries.length,
        correctionAudit: effects.audits.length, correctionOutbox: effects.outbox.length, remainingHeldMinor: 2500, refundMinor: 7500,
        priorEntriesPreserved: true, ledgerUnchanged: true, originalNoticeId: originalNotice.id, correctionNoticeId: shared.id,
        recipientDeliveryId, otherRecipientDenied: true, originalNoticeLinked: true,
      }) });
    });

    expect(journalCount()).toBe(originalJournalCount);
    expect(deliveriesAccepted()).toBe(originalDeliveriesAccepted);
    expect(readInspection(moveIn.inspectionId)).toEqual(moveIn.original);
    await testInfo.attach("resident-inspection-language-continuity", { contentType: "application/json", body: JSON.stringify({
      locale: "es-MX", narrowViewport: 320, homeToExactDelivery: true, exactDisagreementReplay: true,
      localizedAcknowledgment: true, englishAcknowledgmentReadback: true, wrongRecipientDenied: true,
      authoredTextUnchanged: true, evidenceSha256: checksum, sameCurrencyNotice: true, correctionAnchorRetainedLocale: true,
    }) });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("professional inspection appointments keep property-local time through scheduling and cancellation", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3129");
  const { admin, successor, password, org, episode, previousStaff, read } = await prepareLocalMaintenance();
  const path = `/app/tenancies/${episode.tenancyId}/inspections`;
  const followUpsPath = "/app/follow-ups";
  const local = read<{ first: string; next: string }>(`select jsonb_build_object(
    'first',((now() at time zone 'America/New_York')::date+7)::text||'T14:30',
    'next',((now() at time zone 'America/New_York')::date+8)::text||'T10:45');`);
  const countMail = () => read<number>(`select to_json(count(*)) from private.notification_jobs where organization_id=${org};`);
  const mailBefore = countMail();
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, timezoneId: "America/Los_Angeles" });
  const outOfScope = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    await signIn(page, admin.email, password, path);
    const appointments = page.locator("#inspection-appointments");
    await appointments.getByText("Plan an inspection", { exact: true }).click();
    await appointments.getByLabel("Inspection purpose").selectOption("periodic");
    await appointments.getByLabel("Appointment start (America/New_York)").fill(local.first);
    await appointments.getByLabel("Assigned staff").selectOption(previousStaff.membershipId);
    await appointments.getByRole("button", { name: "Schedule inspection" }).click();
    await expect(appointments.getByRole("heading", { name: "Periodic appointment" })).toBeVisible();
    await expect(appointments.getByText(local.first.replace("T", " "), { exact: true })).toBeVisible();
    const scheduled = read<{ id: string; startsAt: string; version: number }>(`select jsonb_build_object('id',a.id,
      'startsAt',a.starts_at,'version',a.version) from private.tenancy_condition_inspection_appointments a
      where a.organization_id=${org} and a.tenancy_id=${quote(episode.tenancyId)} and a.purpose='periodic';`);
    expect(scheduled.version).toBe(1);
    expect(scheduled.startsAt).toBe(read<string>(`select to_jsonb(${quote(local.first)}::timestamp at time zone 'America/New_York');`));
    await page.reload();
    await expect(appointments.getByRole("heading", { name: "Periodic appointment" })).toBeVisible();

    const anchor = `inspection-appointment-${scheduled.id}`;
    const appointmentHref = `${path}#${anchor}`;
    const appointment = page.locator(`#${anchor}`);
    await page.goto(followUpsPath);
    await expect(page.getByRole("heading", { name: "Follow-ups", exact: true })).toBeVisible();
    const openFollowUp = page.getByRole("link", { name: /Periodic inspection appointment/ });
    await expect(openFollowUp).toHaveAttribute("href", appointmentHref);
    await expect(openFollowUp.locator("time")).toHaveText(`${local.first.replace("T", " ")} · America/New_York`);
    await expect(openFollowUp.locator("time")).toHaveAttribute("datetime", scheduled.startsAt);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await openFollowUp.click();
    await expect(page).toHaveURL(appointmentHref);
    await expect(appointment.getByRole("heading", { name: "Periodic appointment" })).toBeInViewport();
    await expect(appointment.getByText(local.first.replace("T", " "), { exact: true })).toBeVisible();

    const other = await outOfScope.newPage();
    await signIn(other, successor.email, password, path);
    await expect(other.getByRole("heading", { name: "Inspection appointments" })).toHaveCount(0);
    await other.goto(followUpsPath);
    await expect(other.getByRole("heading", { level: 2, name: /^\d+ open cases?$/ })).toBeVisible();
    await expect(other.locator(`a[href="${appointmentHref}"]`)).toHaveCount(0);

    await test.step("recover the exact committed appointment change at 320 pixels", async () => {
      await page.setViewportSize({ width: 320, height: 740 });
      const edit = appointment.locator("details").filter({ hasText: "Edit periodic appointment" });
      const time = edit.getByLabel("Appointment start (America/New_York)");
      const staff = edit.getByLabel("Assigned staff");
      const save = edit.getByRole("button", { name: "Save appointment changes", exact: true });
      await edit.locator("summary").click();
      await time.fill(local.next);
      expect(await staff.inputValue()).toBe(previousStaff.membershipId);
      const actionUrl = (url: URL) => url.origin === baseURL && url.pathname === path;
      const isAppointmentAction = (request: Request) => request.method() === "POST" && request.headers()["next-action"]
        && actionUrl(new URL(request.url()));
      const resource = quote(scheduled.id);
      const readChange = () => read<{
        appointment: { id: string; version: number; status: string; scheduledLocal: string; startsAt: string;
          timeZone: string; assigneeMembershipId: string };
        receipts: { operationId: string; actorScope: string; actorId: string; body: unknown }[];
        audits: { operationId: string; actorId: string }[];
        events: { operationId: string; version: number }[];
      }>(`begin read only; select jsonb_build_object(
          'appointment',jsonb_build_object('id',a.id,'version',a.version,'status',a.status,
            'scheduledLocal',to_char(a.scheduled_local,'YYYY-MM-DD"T"HH24:MI'),'startsAt',a.starts_at,
            'timeZone',a.time_zone,'assigneeMembershipId',a.assignee_membership_id),
          'receipts',coalesce((select jsonb_agg(jsonb_build_object('operationId',r.idempotency_key,
            'actorScope',r.actor_scope,'actorId',r.actor_user_id,'body',r.response_body))
            from private.idempotency_records r where r.organization_id=a.organization_id and r.resource_id=a.id
              and r.route='RecordTenancyInspectionAppointment' and r.state='completed' and r.response_body->>'version'='2'),'[]'::jsonb),
          'audits',coalesce((select jsonb_agg(jsonb_build_object('operationId',h.correlation_id,'actorId',h.actor_user_id))
            from audit.audit_events h where h.organization_id=a.organization_id and h.resource_id=a.id
              and h.action_code='tenancy.inspection_appointment_changed'),'[]'::jsonb),
          'events',coalesce((select jsonb_agg(jsonb_build_object('operationId',e.correlation_id,'version',e.payload->'version'))
            from private.outbox_events e where e.organization_id=a.organization_id and e.aggregate_id=a.id
              and e.event_type='tenancy.inspection_appointment_changed'),'[]'::jsonb)
        ) from private.tenancy_condition_inspection_appointments a
        where a.organization_id=${org} and a.tenancy_id=${quote(episode.tenancyId)} and a.id=${resource}; commit;`);
      expect(readChange()).toMatchObject({ appointment: { version: 1 }, receipts: [], audits: [], events: [] });
      let intercepted = false;
      let submitted: Awaited<ReturnType<typeof inspectionSubmission>> | undefined;
      let committed: ReturnType<typeof readChange> | undefined;
      const loseFirstResponse = async (route: Route) => {
        if (intercepted || !isAppointmentAction(route.request())) return route.fallback();
        intercepted = true;
        try {
          submitted = await inspectionSubmission(route.request());
          expect((await route.fetch({ maxRedirects: 0, maxRetries: 0 })).status()).toBe(200);
          committed = readChange();
        } finally {
          await route.abort("connectionreset");
        }
      };
      await page.route(actionUrl, loseFirstResponse);
      const retry = edit.getByRole("button", { name: "Retry same appointment save", exact: true });
      const check = edit.getByRole("link", { name: "Check saved appointment", exact: true });
      try {
        await save.click();
        await expect(edit.getByRole("alert")).toContainText("The appointment save could not be confirmed.");
        await expect(retry).toBeFocused();
        await expect(check).toHaveAttribute("href", appointmentHref);
        await expect(check).toHaveAttribute("target", "_blank");
        await expect(save).toBeDisabled();
        await expect(time).toBeDisabled();
        await expect(time).toHaveValue(local.next);
        await expect(staff).toBeDisabled();
        await expect(staff).toHaveValue(previousStaff.membershipId);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      } finally {
        await page.unroute(actionUrl, loseFirstResponse);
      }
      if (!submitted || !committed) throw new Error("The appointment did not commit before its response was lost.");
      const startsAt = read<string>(`select to_jsonb(${quote(local.next)}::timestamp at time zone 'America/New_York');`);
      expect(committed.appointment).toEqual({ id: scheduled.id, version: 2, status: "scheduled", scheduledLocal: local.next,
        startsAt, timeZone: "America/New_York", assigneeMembershipId: previousStaff.membershipId });
      expect(committed.receipts).toEqual([{ operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), actorScope: `user:${admin.id}`,
        actorId: admin.id, body: { id: scheduled.id, version: 2, status: "scheduled" } }]);
      const { operationId } = committed.receipts[0];
      expect(committed.audits).toEqual([{ operationId, actorId: admin.id }]);
      expect(committed.events).toEqual([{ operationId, version: 2 }]);
      expect(submitted.fields.map(([, value]) => value)).toEqual(expect.arrayContaining([
        admin.id, episode.tenancyId, scheduled.id, operationId, "1", "change", local.next, previousStaff.membershipId,
      ]));

      const [exactPage] = await Promise.all([context.waitForEvent("page"), check.click()]);
      try {
        await expect(exactPage).toHaveURL(appointmentHref);
        await expect(exactPage.locator(`#${anchor} time`)).toHaveText(local.next.replace("T", " "));
      } finally {
        await exactPage.close();
      }
      await expect(retry).toBeVisible();
      const replayResponse = page.waitForResponse((response) => Boolean(isAppointmentAction(response.request())));
      await retry.click();
      const replay = await replayResponse;
      expect(replay.status()).toBe(200);
      expect(await inspectionSubmission(replay.request())).toEqual(submitted);
      await expect(appointment.locator("time")).toHaveText(local.next.replace("T", " "));
      expect(readChange()).toEqual(committed);
      expect(countMail()).toBe(mailBefore);
      await testInfo.attach("inspection-appointment-change-recovery", { contentType: "application/json", body: JSON.stringify({
        appointmentId: scheduled.id, version: committed.appointment.version, timeZone: committed.appointment.timeZone,
        scheduledLocal: local.next, startsAt, receipts: committed.receipts.length, audits: committed.audits.length,
        events: committed.events.length, exactSubmissionReplay: true, checkedInSeparateTab: true, viewportWidth: 320,
      }) });
    });
    await appointment.getByText("Cancel periodic appointment", { exact: true }).click();
    const reason = "The planned inspection time was released.";
    await appointment.getByLabel("Reason for canceling").fill(reason);
    await appointment.getByRole("button", { name: "Cancel appointment", exact: true }).click();
    await expect(appointment.getByText(`Canceled · ${reason}`, { exact: true })).toBeVisible();
    expect(read(`select jsonb_build_object('status',status,'version',version,'reason',cancellation_reason)
      from private.tenancy_condition_inspection_appointments where id=${quote(scheduled.id)};`)).toEqual({ status: "canceled", version: 3, reason });
    expect(read<number>(`select to_json(count(*)) from private.outbox_events where organization_id=${org}
      and aggregate_id=${quote(scheduled.id)} and not (payload ? 'cancellationReason');`)).toBe(3);
    expect(countMail()).toBe(mailBefore);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.goto(followUpsPath);
    await expect(page.getByRole("heading", { level: 2, name: /^\d+ open cases?$/ })).toBeVisible();
    await expect(openFollowUp).toHaveCount(0);
  } finally {
    await Promise.all([context.close(), outOfScope.close()]);
  }
});
