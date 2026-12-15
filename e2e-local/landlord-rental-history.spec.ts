import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { privateActivityText, seedRentalTourActivity } from "../scripts/rental-unit-activity-postgres-fixture.mjs";

const key = () => quote(randomUUID());
const json = (value: object) => `${quote(JSON.stringify(value))}::jsonb`;
const checksum = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function sql<T>(statement: string): T {
  const database = new URL(process.env.CRECY_LANDLORD_HISTORY_E2E_DB_URL ?? "postgresql://invalid.local/test");
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || database.pathname !== "/postgres"
    || api.protocol !== "http:" || api.hostname !== "127.0.0.1" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Rental history qualification requires a disposable loopback stack.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  return JSON.parse(execFileSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000, stdio: ["pipe", "pipe", "pipe"],
  }).trim()) as T;
}

function signedPdf(label: string) {
  let content = `%PDF-1.4\n% Synthetic ${label}\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
  const offsets = objects.map((value, index) => {
    const offset = String(Buffer.byteLength(content)).padStart(10, "0");
    content += `${index + 1} 0 obj\n${value}\nendobj\n`;
    return offset + " 00000 n ";
  });
  return Buffer.from(`${content}xref\n0 4\n0000000000 65535 f \n${offsets.join("\n")}\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(content)}\n%%EOF\n`);
}

test("a landlord recovers the exact rental history in Spanish by keyboard", async ({ page, browser, baseURL }, testInfo) => {
  const postgres = sql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  async function identity(label: string) {
    const email = `rental-history-${label}-${nonce}@example.invalid`;
    const password = `fixture-${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user?.email_confirmed_at) throw new Error("A disposable verified landlord is unavailable.");
    return { id: data.user.id, email, password };
  }
  const landlord = await identity("owner");
  const outsider = await identity("other");
  const service = <T,>(call: string) => sql<T>(`set role service_role; select public.${call};`);
  const owner = <T,>(call: string) => sql<T>(
    `set role authenticated; set request.jwt.claim.sub=${quote(landlord.id)}; select public.${call};`);
  function workspace(id: string, label: string) {
    return service<{ organizationId: string }>(`create_organization_as_actor(${quote(id)},'Synthetic rental history',
      ${quote(`rental-history-${label}-${nonce}`)},'self_managing','US','en-US','America/New_York',
      'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()})`).organizationId;
  }

  const organizationId = workspace(landlord.id, "owner");
  workspace(outsider.id, "outside");
  const org = quote(organizationId);
  const { unitId } = owner<{ unitId: string }>(`create_homeowner_rental(${org},${json({
    property: { kind: "new", accountingBookId: null, legalName: "Synthetic landlord", entityType: "individual", name: "Rental History",
      addressLine1: "7 Fixture Street", addressLine2: "", locality: "Richmond", subdivisionCode: "VA", postalCode: "23220",
      countryCode: "US", timeZone: "America/New_York" },
    space: { name: "History rental", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
      kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
  })},${key()})`);
  const unit = quote(unitId);
  const terms = sql<{ start: string; end: string }[]>(`select jsonb_build_array(
    jsonb_build_object('start',d,'end',d+10),jsonb_build_object('start',d+11,'end',d+45))
    from (select (now() at time zone 'America/New_York')::date d) days;`);

  async function saveRental(label: string, term: (typeof terms)[number], occupancy: "existing" | "future") {
    const bytes = signedPdf(label);
    const hash = checksum(bytes);
    const grant = owner<{ grantId: string; storageBucket: string; storagePath: string }>(`create_document_upload_grant(
      ${org},'unit',${unit},'signed_lease',${quote(label)},${quote(`${occupancy}.pdf`)},'application/pdf',${bytes.length},${key()})`);
    const uploaded = await admin.storage.from(grant.storageBucket).upload(grant.storagePath, bytes, { contentType: "application/pdf" });
    expect(uploaded.error).toBeNull();
    const pdf = service<{ versionId: string; documentId: string }>(`finalize_document(${quote(landlord.id)},${quote(grant.grantId)},${quote(hash)},${key()})`);
    const run = quote(`rental-history-scan-${randomUUID()}`);
    const { jobs } = service<{ jobs: { documentScanJobId: string; documentVersionId: string }[] }>(`claim_document_scan_jobs(1,${run})`);
    expect(jobs).toEqual([expect.objectContaining({ documentVersionId: pdf.versionId })]);
    service(`complete_document_scan_attempt(${quote(jobs[0].documentScanJobId)},${run},'clean',${quote(hash)},'connected_fixture',${key()})`);
    const draft = owner<{ setupId: string; revision: number }>(`save_homeowner_lease_episode(${org},${unit},null,0,${json({
      householdName: label,
      members: [{ firstName: label, lastName: "Fixture", email: `${occupancy}-${nonce}@example.invalid`,
        phoneE164: "", primaryContact: true, financiallyResponsible: true }],
      startDate: term.start, endDate: term.end, documentVersionId: pdf.versionId, occupancy,
      rentAmount: "1300", openingBalance: "0", rentFrequency: "monthly", firstChargeDueDate: term.start, upload: null,
    })},${key()})`);
    return { ...draft, label, term, pdf, hash };
  }

  const initial = await saveRental("Hogar inicial", terms[0], "existing");
  const initialReceipt = owner<{ tenancyId: string; documentVersionId: string; possessionStatus: string }>(
    `activate_homeowner_lease_episode(${org},${unit},${quote(initial.setupId)},${initial.revision},true,true)`);
  expect(initialReceipt).toMatchObject({ documentVersionId: initial.pdf.versionId, possessionStatus: "active" });
  const first = { ...initial, tenancyId: initialReceipt.tenancyId };
  const draft = await saveRental("Hogar siguiente", terms[1], "future");

  const setup = `/app/rentals/${unitId}/setup`;
  const history = `${setup}/history`;
  const exact = (id: string) => `${setup}?setupId=${id}&lang=es-MX`;
  async function signIn(actor: typeof landlord, target: typeof page, path: string) {
    await target.goto(`/login?${new URLSearchParams({ next: path, lang: "es-MX" })}`);
    await target.getByLabel("Correo de trabajo").fill(actor.email);
    await target.getByLabel("Contraseña", { exact: true }).fill(actor.password);
    await target.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  }
  const snapshot = () => sql(`begin read only; select jsonb_build_object(
    'setups',(select jsonb_agg(jsonb_build_object('setupId',s.id,'tenancyId',s.result->>'tenancyId','version',s.draft->>'documentVersionId',
      'checksum',v.sha256_hex,'signedLeaseVersion',l.signed_document_version_id,'revision',s.revision,
      'reviewedRevision',s.activated_revision,'chargeScheduleId',s.result->>'chargeScheduleId') order by s.id)
      from private.homeowner_lease_setups s join public.leases l
        on l.organization_id=s.organization_id and l.id=(s.result->>'leaseId')::uuid
      join public.document_versions v
        on v.organization_id=s.organization_id and v.id=(s.draft->>'documentVersionId')::uuid
      where s.organization_id=${org} and s.unit_id=${unit} and s.status='activated'),
    'allSetups',(select count(*) from private.homeowner_lease_setups where organization_id=${org} and unit_id=${unit}),
    'locale',(select default_locale from public.organizations where id=${org}),
    'tenancies',(select count(*) from public.tenancies where organization_id=${org} and unit_id=${unit}),
    'schedules',(select count(*) from public.charge_schedules where organization_id=${org}),
    'activationAudits',(select count(*) from audit.audit_events where organization_id=${org}
      and action_code='homeowner_lease.activated' and resource_id=${quote(draft.setupId)}),
    'activationOutbox',(select count(*) from private.outbox_events where organization_id=${org}
      and event_type='homeowner_lease.activated' and aggregate_id=${quote(draft.setupId)}),
    'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
    'handoverEvents',(select count(*) from private.tenancy_move_in_events e join public.tenancies t on t.id=e.tenancy_id
      where t.organization_id=${org}),
    'audits',(select count(*) from audit.audit_events where organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events where organization_id=${org}),
    'invitations',(select count(*) from public.invitations where organization_id=${org}),
    'notifications',(select count(*) from private.notification_jobs where organization_id=${org}),
    'providerAttempts',(select count(*) from public.payment_attempts where organization_id=${org})); rollback;`);
  async function recoverOriginalPdf(episode: typeof draft, target = page) {
    const link = target.getByRole("link", { name: "Descarga el PDF original del contrato firmado", exact: true });
    const expected = `/api/v1/documents/${episode.pdf.documentId}/download?versionId=${episode.pdf.versionId}`;
    await expect(link).toHaveAttribute("href", expected);
    const href = await link.getAttribute("href");
    if (!href) throw new Error("The exact signed PDF link lost its destination.");
    const verified = await target.request.get(href);
    expect(verified.status()).toBe(200);
    expect(checksum(await verified.body())).toBe(episode.hash);
  }

  await page.setViewportSize({ width: 320, height: 740 });
  await signIn(landlord, page, exact(draft.setupId));
  await expect(page).toHaveURL(`${baseURL}${exact(draft.setupId)}`);
  const { next, prior, recovery } = await test.step("recover a committed Spanish activation and replay only the reviewed request", async () => {
    expect(snapshot()).toMatchObject({ allSetups: 2, tenancies: 1, schedules: 1, activationAudits: 0, activationOutbox: 0 });
    await page.getByRole("button", { name: "Guarda y revisa la renta", exact: true }).press("Enter");
    await expect(page.getByRole("heading", { name: "Revisa antes de activar" })).toBeVisible();
    await page.getByRole("checkbox", { name: /required parties have signed/ }).check();
    await page.getByRole("checkbox", { name: /checked the opening balance/ }).check();
    const activationUrl = `${baseURL}/api/v1/homeowner-lease-setups/activate`;
    type Receipt = { tenancyId: string; documentVersionId: string; chargeScheduleId: string; possessionStatus: string };
    const requests: { body: string | null; actor: string | undefined }[] = [];
    const responses: Receipt[] = [];
    await page.route(activationUrl, async (route) => {
      const request = route.request();
      expect(request.method()).toBe("POST");
      requests.push({ body: request.postData(), actor: request.headers()["x-crecy-expected-actor"] });
      const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
      expect(upstream.status()).toBe(201);
      expect(upstream.headers()["x-crecy-lease-setup-receipt"]).toBe(`${draft.setupId}.${draft.revision + 1}`);
      responses.push(await upstream.json() as Receipt);
      if (requests.length === 1) await route.abort("connectionreset");
      else await route.fulfill({ response: upstream });
    });
    await page.getByRole("button", { name: "Confirma y activa la renta con contrato firmado", exact: true }).press("Enter");
    const retry = page.getByRole("button", { name: "Reintenta la misma activación", exact: true });
    await expect(retry).toBeEnabled();
    await expect(page.getByRole("alert").filter({ hasText: "No se pudo confirmar la activación." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Carga la versión guardada", exact: true })).toBeDisabled();
    await expect(page.getByRole("heading", { name: "Tu renta con contrato firmado está programada" })).toHaveCount(0);
    const [receipt] = responses;
    expect(receipt).toMatchObject({ documentVersionId: draft.pdf.versionId, possessionStatus: "scheduled" });
    const saved = snapshot();
    expect(saved).toMatchObject({
      tenancies: 2, schedules: 2, handoverEvents: 0, activationAudits: 1, activationOutbox: 1,
      setups: expect.arrayContaining([expect.objectContaining({ setupId: draft.setupId, tenancyId: receipt.tenancyId,
        reviewedRevision: draft.revision + 1, signedLeaseVersion: draft.pdf.versionId, checksum: draft.hash, chargeScheduleId: receipt.chargeScheduleId })]),
    });

    const readback = page.getByRole("link", { name: "Consulta la renta guardada (abre en otra pestaña)", exact: true });
    await expect(readback).toHaveAttribute("href", exact(draft.setupId));
    const [savedPage] = await Promise.all([page.waitForEvent("popup"), readback.press("Enter")]);
    try {
      await expect(savedPage).toHaveURL(`${baseURL}${exact(draft.setupId)}`);
      await expect(savedPage.getByRole("heading", { name: "Tu renta con contrato firmado está programada" })).toBeVisible();
      await recoverOriginalPdf(draft, savedPage);
    } finally {
      await savedPage.close();
    }
    await expect(retry).toBeEnabled();
    await retry.press("Enter");
    await expect(page.getByRole("heading", { name: "Tu renta con contrato firmado está programada" })).toBeVisible();
    await page.unroute(activationUrl);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[0].actor).toBe(landlord.id);
    expect(JSON.parse(requests[0].body ?? "null")).toEqual({
      organizationId, unitId, setupId: draft.setupId, expectedRevision: draft.revision + 1, openingConfirmed: true, agreementConfirmed: true,
    });
    expect(responses).toEqual([receipt, receipt]);
    expect(snapshot()).toEqual(saved);
    return { next: { ...draft, tenancyId: receipt.tenancyId }, prior: saved,
      recovery: { committedResponseDropped: true, sameActorAndReviewedRevisionReplayed: true, exactSpanishReadback: true,
        originalPdfSha256: draft.hash, reviewedRevision: draft.revision + 1, exactReceipt: true, noDuplicateEffects: true } };
  });

  expect(prior).toMatchObject({
    setups: expect.arrayContaining([first, next].map((episode) => expect.objectContaining({
      setupId: episode.setupId, tenancyId: episode.tenancyId, version: episode.pdf.versionId, signedLeaseVersion: episode.pdf.versionId, checksum: episode.hash,
    }))), allSetups: 2, locale: "en-US", handoverEvents: 0, invitations: 0, notifications: 0, providerAttempts: 0,
  });

  async function reviewHandover(episode: typeof first, status: "Iniciada" | "Programada") {
    const handover = page.getByRole("link", { name: "Revisa la entrega de llaves", exact: true });
    const target = `/app/tenancies/${episode.tenancyId}/move-in?lang=es-MX#physical-handover`;
    await expect(handover).toHaveAttribute("href", target);
    await handover.press("Enter");
    await expect(page).toHaveURL(`${baseURL}${target}`);
    const heading = page.getByRole("heading", { name: "Entrega de llaves", exact: true });
    await expect(heading.locator("xpath=ancestor::*[@lang][1]")).toHaveAttribute("lang", "es-MX");
    const physical = page.locator("#physical-handover");
    await expect(physical.getByText(status, { exact: true })).toBeVisible();
    await expect(physical.getByText("No se ha registrado la entrega", { exact: true })).toBeVisible();
    const confirm = page.getByRole("button", { name: "Confirma las llaves y el estado de la vivienda" });
    if (status === "Iniciada") {
      await expect(confirm).toBeEnabled();
      await expect(page.getByLabel("Fecha real de entrega", { exact: true })).toHaveValue(episode.term.start);
      await expect(page.getByRole("checkbox", { name: /Revisé el contrato y el calendario de cobros/ })).not.toBeChecked();
    } else {
      await expect(confirm).toHaveCount(0);
    }
    await page.goBack();
    await expect(page).toHaveURL(`${baseURL}${exact(episode.setupId)}`);
  }

  await page.goto(exact(first.setupId));
  await expect(page).toHaveURL(`${baseURL}${exact(first.setupId)}`);
  await expect(page.getByRole("heading", { name: "Tu renta con contrato firmado está configurada" })).toBeVisible();
  await recoverOriginalPdf(first);
  await reviewHandover(first, "Iniciada");
  const historyLink = page.getByRole("link", { name: "Consultar el historial de la renta" });
  await expect(historyLink).toHaveAttribute("href", `${history}?lang=es-MX`);
  await historyLink.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${history}?lang=es-MX`);
  const historyHeading = page.getByRole("heading", { name: "Historial de la renta" });
  await expect(historyHeading.locator("xpath=ancestor::*[@lang][1]")).toHaveAttribute("lang", "es-MX");

  await page.goto(`${history}?after=history.${randomUUID()}&lang=es-MX`);
  const stalePage = "Esta página del historial de la renta no está disponible. Volver a la primera página";
  await expect(page.getByRole("alert").filter({ hasText: stalePage })).toHaveText(stalePage);
  await expect(page.getByRole("list", { name: "Registros de renta" })).toHaveCount(0);
  await page.getByRole("link", { name: "Volver a la primera página" }).press("Enter");
  await expect(page).toHaveURL(`${baseURL}${history}?lang=es-MX`);
  await expect(page.getByText("2 registros de renta")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  const historyList = page.getByRole("list", { name: "Registros de renta" });
  const firstRow = historyList.getByRole("link", { name: /Hogar inicial.*Activa/ });
  const nextRow = historyList.getByRole("link", { name: /Hogar siguiente.*Programada/ });
  await expect(firstRow).toHaveAttribute("href", exact(first.setupId));
  await expect(nextRow).toHaveAttribute("href", exact(next.setupId));
  await page.getByRole("link", { name: "Volver a la configuración de la renta" }).focus();
  await page.keyboard.press("Tab");
  await expect(nextRow).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${exact(next.setupId)}`);
  await expect(page.getByRole("heading", { name: "Tu renta con contrato firmado está programada" })).toBeVisible();
  await reviewHandover(next, "Programada");
  await recoverOriginalPdf(next);

  const newSetup = `${setup}?new=1&lang=es-MX`;
  async function openBlankSetup(label: string) {
    const nextSetup = page.getByRole("link", { name: label });
    await expect(nextSetup).toHaveAttribute("href", newSetup);
    await nextSetup.press("Enter");
    await expect(page).toHaveURL(`${baseURL}${newSetup}`);
    const heading = page.getByRole("heading", { name: "Registra una renta con contrato firmado" });
    await expect(heading.locator("xpath=ancestor::*[@lang][1]")).toHaveAttribute("lang", "es-MX");
    await expect(page.getByLabel("Nombre del hogar")).toHaveValue("");
    await expect(page.getByLabel("Nombre — inquilino 1")).toHaveValue("");
    await expect(page.getByLabel("Monto de la renta (USD)")).toHaveValue("");
  }
  await openBlankSetup("Registra otra renta con contrato firmado");
  await page.getByRole("link", { name: "Volver a mi renta", exact: true }).press("Enter");
  await expect(page).toHaveURL(`${baseURL}/app/rentals/${unitId}?lang=es-MX`);
  await openBlankSetup("Registra un contrato de renta futuro");

  await page.goto(history);
  await expect(page.getByRole("heading", { name: "Rental history" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Hogar siguiente.*scheduled/ }))
    .toHaveAttribute("href", `${setup}?setupId=${next.setupId}`);

  const denied = await browser.newContext({ baseURL });
  try {
    const different = await denied.newPage();
    await signIn(outsider, different, "/app/rentals?lang=es-MX");
    await expect(different).toHaveURL(`${baseURL}/app/rentals?lang=es-MX`);
    const deniedHistory = await different.goto(`${history}?lang=es-MX`);
    expect(deniedHistory?.status()).toBe(404);
    await expect(different.getByText(next.label)).toHaveCount(0);
    await different.goto(exact(next.setupId));
    await expect(different.getByRole("alert").filter({ hasText: "No se pudo cargar esta configuración." })).toBeVisible();
    await expect(different.getByRole("link", { name: "Descarga el PDF original del contrato firmado" })).toHaveCount(0);
  } finally {
    await denied.close();
  }
  expect(snapshot()).toEqual(prior);
  await writeFile(testInfo.outputPath("landlord-rental-history-evidence.json"), JSON.stringify({
    postgres, locales: ["es-MX", "en-US"], keyboardOpenedExactCase: true, staleCursorRecovered: true, unrelatedWorkspaceDenied: true,
    openedBlankSpanishSetupFromReceiptAndRental: true, openedExactSpanishPhysicalHandover: true,
    originalSignedPdfsRecoveredFromReceipts: true, originalState: prior, unchangedAfterHistoryReads: true,
    activationRecovery: recovery,
  }, null, 2), { mode: 0o600 });
});

test("a landlord pages and reopens exact rental activity in Spanish", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3285");
  const postgres = sql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID();
  const email = `activity-${nonce}@example.invalid`;
  const password = `fixture-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user?.email_confirmed_at) throw new Error("A disposable verified landlord is unavailable.");
  const actor = quote(data.user.id);
  const { organizationId } = sql<{ organizationId: string }>(`set role service_role; select public.create_organization_as_actor(
    ${actor},'Synthetic rental activity',${quote(`rental-activity-${nonce}`)},'self_managing','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()});`);
  const org = quote(organizationId);
  function rental(name: string) {
    const scope = sql<{ unitId: string; propertyId: string }>(`set role authenticated; set request.jwt.claim.sub=${actor};
      select public.create_homeowner_rental(${org},${json({
        property: { kind: "new", accountingBookId: null, legalName: `${name} fixture owner`, entityType: "individual", name,
          addressLine1: "17 Fixture Lane", addressLine2: "", locality: "Richmond", subdivisionCode: "VA", postalCode: "23220",
          countryCode: "US", timeZone: "America/New_York" },
        space: { name, type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private", kitchen: "private", bathroom: "private",
          laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
      })},${key()});`);
    return { organizationId, ...scope };
  }
  const primary = rental("Selected activity rental");
  const sibling = rental("Sibling activity rental");
  const seed = (scope: typeof primary) => seedRentalTourActivity((statement) => sql(`${statement}\nselect to_json(true);`), scope);
  const activity = seed(primary);
  activity.append(1, 16);
  activity.append(17, 17, { earlier: true });
  const other = seed(sibling);
  other.append(1, 1);

  const footprint = () => sql<string>(`select to_json(encode(sha256(convert_to(jsonb_build_array(
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.rental_tour_requests t where t.organization_id=${org}),
    (select jsonb_agg(to_jsonb(e) order by e.id) from private.outbox_events e where e.organization_id=${org}),
    (select jsonb_agg(to_jsonb(e) order by e.id) from audit.audit_events e where e.organization_id=${org}),
    (select count(*) from private.notification_jobs where organization_id=${org}),
    (select count(*) from public.payment_attempts where organization_id=${org}))::text,'UTF8')),'hex'));`);
  const before = footprint();
  const path = `/app/rentals/${primary.unitId}`;
  const newest = `${path}?lang=es-MX#rental-activity`;
  const activityHref = (parameter: "activityAfter" | "activityEvent", value: string) =>
    `${path}?${parameter}=${value}&lang=es-MX#rental-activity`;
  const tourHref = `${path}/tours?ref=${activity.reference}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/login?${new URLSearchParams({ next: `${path}?lang=es-MX`, lang: "es-MX" })}`);
  await page.getByLabel("Correo de trabajo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  await expect(page).toHaveURL(`${baseURL}${path}?lang=es-MX`);

  const panel = page.getByRole("region", { name: "Actividad de la renta" });
  const confirmed = panel.getByRole("link", { name: "Visita confirmada", exact: true });
  const previous = panel.getByRole("link", { name: "Actividad anterior", exact: true });
  const returnToNewest = panel.getByRole("link", { name: "Volver a la actividad más reciente", exact: true });
  const oldTour = panel.getByRole("link", { name: "Visita reprogramada", exact: true });
  await expect(panel.getByText("17 registros de actividad", { exact: true })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Revisa la solicitud de visita", exact: true })).toHaveAttribute("href", tourHref);
  await expect(confirmed).toHaveCount(15);
  await expect(oldTour).toHaveCount(0);
  const olderPage = activityHref("activityAfter", activity.eventKey(2));
  await expect(previous).toHaveAttribute("href", olderPage);
  await previous.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${olderPage}`);
  await expect(panel.getByText("17 registros de actividad", { exact: true })).toBeVisible();
  await expect(confirmed).toHaveCount(1);
  await expect(oldTour).toHaveAttribute("href", tourHref);
  await expect(previous).toHaveCount(0);
  const olderEntry = activityHref("activityEvent", activity.eventKey(17));
  const exact = panel.getByRole("link", { name: /^Ver detalle de la actividad\s*,\s*Visita reprogramada$/ });
  await expect(exact).toHaveAttribute("href", olderEntry);
  await exact.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${olderEntry}`);
  await expect(oldTour).toHaveAttribute("href", tourHref);
  await expect(panel.locator("time")).toHaveAttribute("datetime", /\.123455(?:Z|[+-]\d{2}:\d{2})$/);
  await expect(confirmed).toHaveCount(0);
  const html = await page.content();
  expect(html).not.toContain(privateActivityText);
  expect(html).not.toContain(activity.id(17));
  await expect(returnToNewest).toHaveAttribute("href", newest);

  for (const parameter of ["activityAfter", "activityEvent"] as const) {
    await page.goto(activityHref(parameter, other.eventKey(1)));
    await expect(panel.getByRole("alert")).toContainText(parameter === "activityAfter"
      ? "Esta página de actividad ya no está disponible." : "Este registro de actividad no está disponible.");
    await expect(confirmed).toHaveCount(0);
    await expect(oldTour).toHaveCount(0);
    await expect(panel.getByText(other.reference)).toHaveCount(0);
    await expect(returnToNewest).toHaveAttribute("href", newest);
  }
  await returnToNewest.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${newest}`);
  await expect(confirmed).toHaveCount(15);
  expect(footprint()).toBe(before);
  await testInfo.attach("landlord-rental-activity", { contentType: "application/json", body: JSON.stringify({
    postgres, locale: "es-MX", viewportWidth: 390, unitId: primary.unitId, total: 17, pageSizes: [15, 2],
    olderPage, olderEntry, exactOlderEntry: true, foreignCursorAndEntryDenied: true, readSideEffects: false,
  }) });
});

test("a scoped professional pages and reopens exact rental activity in Spanish", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3285");
  const postgres = sql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID();
  async function identity(role: string) {
    const email = `professional-activity-${role}-${nonce}@example.invalid`;
    const password = `fixture-${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user?.email_confirmed_at) throw new Error("A disposable verified professional is unavailable.");
    return { id: data.user.id, email, password };
  }
  const owner = await identity("owner");
  const staff = await identity("staff");
  const { organizationId } = sql<{ organizationId: string }>(`set role service_role; select public.create_organization_as_actor(
    ${quote(owner.id)},'Synthetic professional rental activity',${quote(`professional-activity-${nonce}`)},
    'property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()});`);
  const org = quote(organizationId);
  const [entity, book, membership] = Array.from({ length: 3 }, key);
  const rental = (name: string) => ({ organizationId, propertyId: randomUUID(), unitId: randomUUID(), name });
  const primary = rental("Professional activity rental");
  const sibling = rental("Other property activity rental");
  const runSeed = (statement: string) => sql(`${statement}\nselect to_json(true);`);
  runSeed(`begin;
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,created_by)
      values(${entity},${org},'Professional activity fixture entity','Professional activity fixture entity','US','company',${quote(owner.id)});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${book},${org},${entity},'Professional activity fixture book','USD');
    insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      name,property_type,country_code,address_line1,time_zone,status)
      select ids.id,${org},${entity},${book},(select id from public.country_profiles where code='US_NATIONAL'),
        ids.name,'multifamily','US','20 Fixture Lane','America/New_York','active'
      from (values (${quote(primary.propertyId)}::uuid,${quote(primary.name)}),(${quote(sibling.propertyId)}::uuid,${quote(sibling.name)})) ids(id,name);
    insert into public.units(id,organization_id,property_id,unit_code)
      values(${quote(primary.unitId)},${org},${quote(primary.propertyId)},${quote(primary.name)}),
        (${quote(sibling.unitId)},${org},${quote(sibling.propertyId)},${quote(sibling.name)});
    insert into public.profiles(user_id) values(${quote(staff.id)}) on conflict do nothing;
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values(${membership},${org},${quote(staff.id)},'property_manager','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values(${org},${membership},${quote(primary.propertyId)});
    commit;`);
  const activity = seedRentalTourActivity(runSeed, primary);
  activity.append(1, 16);
  activity.append(17, 17, { earlier: true });
  const other = seedRentalTourActivity(runSeed, sibling);
  other.append(1, 1);

  const footprint = () => sql(`select jsonb_build_object(
    'tours',(select jsonb_agg(to_jsonb(t) order by t.id) from public.rental_tour_requests t where t.organization_id=${org}),
    'events',(select jsonb_agg(to_jsonb(e) order by e.id) from private.outbox_events e where e.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events where organization_id=${org}),
    'notifications',(select count(*) from private.notification_jobs where organization_id=${org}));`);
  const before = footprint();
  const path = `/app/rentals/${primary.unitId}`;
  const activityHref = (parameter: "activityAfter" | "activityEvent", value: string) =>
    `${path}?${parameter}=${value}&lang=es-MX#rental-activity`;
  const newest = `${path}?lang=es-MX#rental-activity`;
  const tourHref = `${path}/tours?ref=${activity.reference}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/login?${new URLSearchParams({ next: `${path}?lang=es-MX`, lang: "es-MX" })}`);
  await page.getByLabel("Correo de trabajo").fill(staff.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(staff.password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).press("Enter");
  await expect(page).toHaveURL(`${baseURL}${path}?lang=es-MX`);
  await expect(page.getByRole("heading", { name: `Arrendamiento · ${primary.name}`, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Administra el anuncio", exact: true })).toHaveCount(0);

  const panel = page.getByRole("region", { name: "Actividad de la renta" });
  const confirmed = panel.getByRole("link", { name: "Visita confirmada", exact: true });
  const previous = panel.getByRole("link", { name: "Actividad anterior", exact: true });
  const returnToNewest = panel.getByRole("link", { name: "Volver a la actividad más reciente", exact: true });
  const oldTour = panel.getByRole("link", { name: "Visita reprogramada", exact: true });
  await expect(panel.getByText("17 registros de actividad", { exact: true })).toBeVisible();
  await expect(panel.getByRole("listitem")).toHaveCount(15);
  await expect(confirmed).toHaveCount(15);
  await expect(oldTour).toHaveCount(0);
  const olderPage = activityHref("activityAfter", activity.eventKey(2));
  await expect(previous).toHaveAttribute("href", olderPage);
  await previous.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${olderPage}`);
  await expect(panel.getByText("17 registros de actividad", { exact: true })).toBeVisible();
  await expect(panel.getByRole("listitem")).toHaveCount(2);
  await expect(oldTour).toHaveAttribute("href", tourHref);
  await expect(previous).toHaveCount(0);

  const olderEntry = activityHref("activityEvent", activity.eventKey(17));
  const exact = panel.getByRole("link", { name: /^Ver detalle de la actividad\s*,\s*Visita reprogramada$/ });
  await expect(exact).toHaveAttribute("href", olderEntry);
  await exact.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${olderEntry}`);
  await expect(panel.getByRole("listitem")).toHaveCount(1);
  await expect(oldTour).toHaveAttribute("href", tourHref);
  const html = await page.content();
  expect(html).not.toContain(privateActivityText);
  expect(html).not.toContain(activity.id(17));

  for (const parameter of ["activityAfter", "activityEvent"] as const) {
    await page.goto(activityHref(parameter, other.eventKey(1)));
    await expect(panel.getByRole("alert")).toContainText(parameter === "activityAfter"
      ? "Esta página de actividad ya no está disponible." : "Este registro de actividad no está disponible.");
    await expect(panel.getByRole("listitem")).toHaveCount(0);
    await expect(panel.getByText(other.reference)).toHaveCount(0);
    await expect(returnToNewest).toHaveAttribute("href", newest);
  }
  await returnToNewest.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${newest}`);
  await expect(confirmed).toHaveCount(15);
  expect(footprint()).toEqual(before);
  await testInfo.attach("professional-rental-activity", { contentType: "application/json", body: JSON.stringify({
    postgres, locale: "es-MX", viewportWidth: 390, unitId: primary.unitId, total: 17, pageSizes: [15, 2],
    olderPage, olderEntry, exactOlderEntry: true, foreignCursorAndEntryDenied: true, ownerListingControlAbsent: true,
    readSideEffects: false,
  }) });
});
