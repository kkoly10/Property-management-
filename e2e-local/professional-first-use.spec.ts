import { expect, test, type Page, type Request } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";
import { signupResumePath } from "../src/lib/marketing/acquisition";

const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const databaseUrl = process.env.CRECY_PROFESSIONAL_E2E_DB_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

function nativeSql<T>(statement: string): T {
  if (new URL(apiOrigin).hostname !== "127.0.0.1" || new URL(databaseUrl).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Professional qualification requires the selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("PG")) delete env[name];
  }
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", databaseUrl, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Local PostgreSQL command failed: ${result.stderr.trim() || "no response"}`);
  return JSON.parse(result.stdout.trim()) as T;
}

function serviceCommand<T>(expression: string): T {
  return nativeSql<T>(`begin; set local role service_role; select to_json(${expression}); commit;`);
}

async function withSetupReadUnavailable(relation: "public.accounting_books" | "public.properties", check: () => Promise<void>) {
  type TableGrant = { grantee: string; grantor: string; privilege: string; grantable: boolean };
  const readAccess = () => nativeSql<{ owner: string; canReadId: boolean; columns: string[]; grants: TableGrant[] }>(`
    select jsonb_build_object('owner', pg_get_userbyid(c.relowner),
      'canReadId', has_column_privilege('authenticated', c.oid, 'id', 'SELECT'),
      'columns', coalesce((select jsonb_agg(a.attname order by a.attnum, g.grantor)
        from pg_attribute a cross join lateral aclexplode(a.attacl) g
        where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
          and g.grantee='authenticated'::regrole and g.privilege_type='SELECT'), '[]'::jsonb),
      'grants', coalesce((select jsonb_agg(jsonb_build_object(
        'grantee', pg_get_userbyid(g.grantee), 'grantor', pg_get_userbyid(g.grantor),
        'privilege', g.privilege_type, 'grantable', g.is_grantable)
        order by g.grantee, g.grantor, g.privilege_type, g.is_grantable)
        from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) g), '[]'::jsonb))
    from pg_class c where c.oid=${literal(relation)}::regclass;
  `);
  const originalAccess = readAccess();
  const isAuthenticatedSelect = (grant: TableGrant) => grant.grantee === "authenticated" && grant.privilege === "SELECT";
  const directSelect = originalAccess.grants.filter(isAuthenticatedSelect);
  expect(originalAccess.canReadId).toBe(true);
  expect(originalAccess.columns).toEqual([]);
  expect(directSelect).toHaveLength(1);
  expect(directSelect[0].grantor).toBe(originalAccess.owner);
  const ownerRole = `"${originalAccess.owner.replaceAll('"', '""')}"`;
  const changeAccess = (statement: string) => nativeSql<number>(`begin; set local role ${ownerRole}; ${statement}; commit; select 1;`);
  try {
    // Withhold one direct read in the disposable stack and leave the RPC policies intact.
    changeAccess(`revoke select on table ${relation} from authenticated restrict`);
    expect(readAccess()).toEqual({
      ...originalAccess, canReadId: false, grants: originalAccess.grants.filter((grant) => !isAuthenticatedSelect(grant)),
    });
    await check();
  } finally {
    changeAccess(`grant select on table ${relation} to authenticated${directSelect[0].grantable ? " with grant option" : ""}`);
    expect(readAccess()).toEqual(originalAccess);
  }
}

function expectNarrow(page: Page) {
  return expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
}

test("a professional operator resumes setup and imports the first portfolio in Spanish without a manual property", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);

  const nonce = randomUUID().slice(0, 12);
  const email = `professional-first-use-${nonce}@example.invalid`;
  const password = `local-fixture-${randomUUID()}`;
  const workspaceName = `Professional qualification ${nonce}`;
  const slug = `professional-qualification-${nonce}`;
  const company = "Synthetic Management Inc";
  const propertyName = "Synthetic First Portfolio";
  const sourceTitle = "First portfolio fixture";
  const sourceFilename = "first-portfolio.csv";
  const csv = Buffer.from([
    "Property,Type,Address,City,Province,Postal,Country,TZ,Unit",
    `${propertyName},multifamily,21 Synthetic Way,Toronto,ON,M5V 3L9,CA,America/Toronto,Suite 101`,
    `${propertyName},multifamily,21 Synthetic Way,Toronto,ON,M5V 3L9,CA,America/Toronto,Suite 102`,
    "",
  ].join("\n"));
  const digest = createHash("sha256").update(csv).digest("hex");
  const admin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const seeded = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (seeded.error || !seeded.data.user?.email_confirmed_at) throw new Error("Could not seed the confirmed local operator identity.");
  const actor = seeded.data.user.id;

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const tablet = await browser.newContext({ viewport: { width: 768, height: 920 }, baseURL });
  const first = await phone.newPage();
  const second = await tablet.newPage();
  const recheckSources = first.getByRole("button", { name: "Busca hojas de cálculo que pasaron el análisis", exact: true });
  const propertyCount = () => nativeSql<number>(`
    select count(*)::integer from public.properties p
    join public.organizations o on o.id=p.organization_id where o.slug=${literal(slug)};
  `);
  let intentId = "";
  let uploadedDocumentId = "";
  let versionId = "";
  let jobId = "";
  let downloadedOriginalHash = "";

  async function signIn(page: Page) {
    const next = signupResumePath(intentId, "property_manager");
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/onboarding\/organization\?path=property_manager&intent=/);
  }

  try {
    await test.step("carry the browser's Canada annual Pro preference into confirmed operator setup", async () => {
      await first.goto("/pricing");
      await first.getByRole("button", { name: "Canada", exact: true }).click();
      await first.getByRole("button", { name: "Annual", exact: true }).click();
      await first.getByRole("link", { name: "Start with Pro", exact: true }).click();
      await expect(first).toHaveURL(/\/signup\?/);
      const preference = new URL(first.url()).searchParams;
      expect(Object.fromEntries(preference)).toEqual({ plan: "pro", country: "CA", period: "annual" });
      await first.getByLabel("What would you like to manage?").selectOption("property_manager");
      await expect(first.getByText("Pro · Canada", { exact: true })).toBeVisible();
      // Bind the preference to the confirmed synthetic actor without requesting a real signup email.
      intentId = serviceCommand<string>(
        `public.create_signup_pricing_intent(${[actor, "property_manager", preference.get("plan")!,
          preference.get("country")!, preference.get("period")!].map(literal).join(",")})`,
      );
      expect(intentId).toMatch(/^[0-9a-f-]{36}$/);
      await signIn(first);
      await expect(first.getByText(/Plan preference Pro · Canada · annual/)).toBeVisible();
      await expect(first.getByText("Growth trial · 30 days", { exact: true })).toBeVisible();
      await expect(first.locator("#headquartersCountryCode")).toHaveValue("CA");
      await expect(first.locator("#defaultLocale")).toHaveValue("en-CA");
      await expect(first.locator("#defaultTimeZone")).toHaveValue("America/Toronto");
      await first.getByLabel("Workspace name").fill(workspaceName);
      await first.getByLabel("Workspace identifier").fill(slug);
      await first.getByRole("button", { name: "Save workspace draft" }).click();
      await expect(first.getByRole("status").filter({ hasText: "Draft saved" })).toBeVisible();
      await expectNarrow(first);
    });

    await test.step("restore workspace and book inputs across browser contexts with active scope", async () => {
      await signIn(second);
      await expect(second.getByLabel("Workspace name")).toHaveValue(workspaceName);
      await expect(second.getByLabel("Workspace identifier")).toHaveValue(slug);
      await expect(second.locator('input[name="acceptedTerms"]')).not.toBeChecked();
      await second.locator('input[name="acceptedTerms"]').check();
      await second.getByRole("button", { name: "Create Crecy workspace" }).click();
      await expect(second).toHaveURL(/\/onboarding\/entity$/);
      await expect(second.getByLabel("Functional currency")).toHaveValue("CAD");
      await second.getByLabel("Legal name").fill(company);
      await second.getByRole("button", { name: "Save draft" }).click();
      await expect(second.getByRole("status").filter({ hasText: "Draft saved" })).toBeVisible();

      await test.step("retry the Spanish entity page before exposing the saved draft or book actions", async () => {
        const readSavedDraft = () => nativeSql<{
          organizationId: string; revision: number; draft: { legalName: string }; receipt: unknown; openBooks: number;
        }>(`
          select jsonb_build_object('organizationId', o.id, 'revision', s.revision,
            'draft', s.draft, 'receipt', s.operation_receipt, 'openBooks',
            (select count(*) from public.accounting_books b where b.organization_id=o.id and b.status='open'))
          from private.workspace_book_setup s join public.organizations o on o.id=s.organization_id
          where o.slug=${literal(slug)} and s.updated_by=${literal(actor)}::uuid;
        `);
        const saved = readSavedDraft();
        expect(saved).toMatchObject({ revision: 1, draft: { legalName: company }, receipt: null, openBooks: 0 });
        const retryPath = "/onboarding/entity?lang=es-MX";
        const destination = `${baseURL}${retryPath}`;
        const notice = first.getByRole("alert").filter({ hasText: "No pudimos comprobar si este espacio de trabajo ya tiene un libro contable abierto." });
        const retry = first.getByRole("link", { name: "Vuelve a cargar la configuración de la entidad", exact: true });
        await withSetupReadUnavailable("public.accounting_books", async () => {
          await first.goto(retryPath);
          await expect(first).toHaveURL(destination);
          await expect(notice).toBeVisible();
          await expect(first.getByLabel("Nombre legal", { exact: true })).toHaveCount(0);
          await expect(first.getByRole("button", { name: "Guarda el borrador", exact: true })).toHaveCount(0);
          await expect(first.getByRole("button", { name: "Crea la entidad y el libro", exact: true })).toHaveCount(0);
          await expect(retry).toHaveAttribute("href", retryPath);
        });
        const reloaded = first.waitForRequest((request) => request.isNavigationRequest() && request.method() === "GET"
          && request.url() === destination);
        await retry.press("Enter");
        await reloaded;
        await expect(first).toHaveURL(destination);
        await expect(notice).toHaveCount(0);
        await expect(first.getByLabel("Nombre legal", { exact: true })).toHaveValue(company);
        await expect(first.getByLabel("Moneda funcional", { exact: true })).toHaveValue("CAD");
        await expect(first.locator('input[name="revision"]')).toHaveValue(String(saved.revision));
        expect(readSavedDraft()).toEqual(saved);
        await testInfo.attach("professional entity setup read recovery", {
          contentType: "application/json",
          body: JSON.stringify({ locale: "es-MX", retryPath, organizationId: saved.organizationId,
            draftRevision: saved.revision, directReadDenied: true, originalAclRestored: true,
            writeControlsHidden: true, exactDraftRecovered: true, draftUnchanged: true, booksCreated: 0 }),
        });
      });

      await first.goto("/app?lang=es-MX");
      await expect(first.getByRole("heading", { name: "Centro de operaciones", exact: true })).toBeVisible();
      await first.getByRole("link", { name: "Configura el libro contable", exact: true }).click();
      await expect(first).toHaveURL(`${baseURL}/onboarding/entity?lang=es-MX`);
      await expect(first.getByLabel("Nombre legal")).toHaveValue(company);
      await expect(first.getByLabel("Moneda funcional")).toHaveValue("CAD");
      await first.getByLabel("Nombre para mostrar").fill("Synthetic Operations");
      await first.getByLabel("Nombre del libro contable").fill("Canada operating book");
      await first.getByRole("button", { name: "Crea la entidad y el libro", exact: true }).click();
      await expect(first).toHaveURL(`${baseURL}/onboarding/property?lang=es-MX`);
      expect(propertyCount()).toBe(0);
      await first.screenshot({ path: testInfo.outputPath("390px-professional-import-first.png"), fullPage: true });
    });

    await test.step("open the public assessment and return to the exact Spanish portfolio setup", async () => {
      const book = first.getByLabel("Entidad operativa y libro contable", { exact: true });
      const bookId = await book.inputValue();
      expect(bookId).toMatch(/^[0-9a-f-]{36}$/);
      const assessmentCount = () => nativeSql<number>("select to_json(count(*)) from private.enterprise_assessments;");
      const before = assessmentCount();
      const assessment = first.getByRole("link", { name: "Solicita una evaluación de implementación (formulario en inglés)", exact: true });
      await expect(assessment).toHaveAttribute("href", "/enterprise");
      await expect(assessment).toHaveAttribute("hreflang", "en");
      await expect(assessment).toHaveAttribute("referrerpolicy", "no-referrer");
      await expectNarrow(first);
      await assessment.press("Enter");
      await expect(first).toHaveURL(`${baseURL}/enterprise`);
      await expect(first.getByRole("heading", { name: "Request an implementation assessment", exact: true })).toBeVisible();
      await first.goBack();
      await expect(first).toHaveURL(`${baseURL}/onboarding/property?lang=es-MX`);
      await expect(book).toHaveValue(bookId);
      expect(propertyCount()).toBe(0);
      expect(assessmentCount()).toBe(before);
      await testInfo.attach("professional assessment entry and book recovery", {
        contentType: "application/json",
        body: JSON.stringify({
          bookId, setupLocale: "es-MX", formLanguage: "en", path: "/enterprise",
          exactBookRecovered: true, assessmentsCreated: 0, propertiesCreated: 0,
        }),
      });
    });

    await test.step("defer setup and resume it from the localized command center without creating inventory", async () => {
      await first.getByRole("link", { name: "Continúa después", exact: true }).click();
      await expect(first).toHaveURL(`${baseURL}/app?lang=es-MX`);
      await expect(first.getByRole("heading", { name: "Centro de operaciones", exact: true })).toBeVisible();
      await expect(first.getByRole("heading", { name: "Pagos y conciliación", exact: true })).toBeVisible();
      await first.getByRole("button", { name: "Aplica los filtros", exact: true }).click();
      await expect(first).toHaveURL((url) => url.pathname === "/app" && url.searchParams.get("lang") === "es-MX" && url.searchParams.has("from"));
      await first.getByRole("link", { name: "Restablece los filtros", exact: true }).click();
      await expect(first).toHaveURL(`${baseURL}/app?lang=es-MX`);
      await first.getByRole("link", { name: "Configura tu portafolio", exact: true }).click();
      await expect(first).toHaveURL(`${baseURL}/onboarding/property?lang=es-MX`);
      expect(propertyCount()).toBe(0);
      await expectNarrow(first);
    });

    await test.step("use the import-first route to upload a private source and verify quarantine admission", async () => {
      await first.getByRole("link", { name: "Importa el portafolio" }).click();
      await expect(first).toHaveURL(`${baseURL}/app/imports/new?lang=es-MX`);
      await expect(first.getByText("Aún no hay una hoja de cálculo aprobada por el análisis de seguridad", { exact: true })).toBeVisible();
      await first.getByLabel("Título de la hoja de cálculo", { exact: true }).fill(sourceTitle);
      await first.getByLabel("Archivo CSV o Excel", { exact: true }).setInputFiles({ name: sourceFilename, mimeType: "text/csv", buffer: csv });
      await expectNarrow(first);
      const finalize = first.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
      await first.getByRole("button", { name: "Sube la hoja de cálculo de forma segura", exact: true }).click();
      const response = await finalize;
      expect(response.ok()).toBe(true);
      const receipt = await response.json();
      uploadedDocumentId = receipt.documentId;
      versionId = receipt.versionId;
      expect(uploadedDocumentId).toMatch(/^[0-9a-f-]{36}$/);
      expect(versionId).toMatch(/^[0-9a-f-]{36}$/);
      await expect(first.getByRole("alert").filter({ hasText: "La hoja de cálculo permanece en cuarentena" })).toBeVisible();
      await expect(first.getByRole("button", { name: "Inicia la importación", exact: true })).toBeDisabled();
      await recheckSources.click();
      await expect(first).toHaveURL(`${baseURL}/app/imports/new?lang=es-MX`);
      await expect(first.getByText("Hoja de cálculo recibida", { exact: true })).toHaveCount(0);
      await expect(first.getByText("Aún no hay una hoja de cálculo aprobada por el análisis de seguridad", { exact: true })).toBeVisible();
      await expect(first.getByLabel("Hoja de cálculo aprobada por el análisis", { exact: true })).toBeDisabled();
      await expect(first.getByRole("button", { name: "Inicia la importación", exact: true })).toBeDisabled();
      expect(nativeSql<Record<string, unknown>>(`
        select jsonb_build_object('type', d.document_type, 'organizationWide', d.property_id is null,
          'uploadStatus', dv.upload_status, 'checksumMatches', dv.sha256_hex=${literal(digest)})
        from public.documents d
        join public.organizations o on o.id=d.organization_id and o.slug=${literal(slug)}
        join public.document_versions dv on dv.organization_id=d.organization_id and dv.document_id=d.id
        where d.id=${literal(uploadedDocumentId)}::uuid and dv.id=${literal(versionId)}::uuid;`
      )).toEqual({ type: "portfolio_import", organizationWide: true, uploadStatus: "quarantined", checksumMatches: true });
      expect(propertyCount()).toBe(0);
    });

    await test.step("admit the exact uploaded version using the local deterministic scanner fixture", async () => {
      const scanRun = `professional-qualification-${nonce}`;
      const queue = serviceCommand<{ jobs: { documentVersionId: string; documentScanJobId: string }[] }>(
        `public.claim_document_scan_jobs(1,${literal(scanRun)})`,
      );
      const job = queue.jobs.find((item) => item.documentVersionId === versionId);
      expect(job, "Native scan job must bind to the exact source version uploaded in the browser").toBeDefined();
      // This exercises claim/settlement and checksum admission, without asserting a malware provider verdict.
      serviceCommand(`public.complete_document_scan_attempt(${[job!.documentScanJobId, scanRun,
        "clean", digest, "connected_fixture", randomUUID()].map(literal).join(",")})`);
      await recheckSources.click();
      await expect(first).toHaveURL(`${baseURL}/app/imports/new?lang=es-MX`);
      const phoneSourcePicker = first.getByLabel("Hoja de cálculo aprobada por el análisis", { exact: true });
      await phoneSourcePicker.selectOption({ label: `${sourceTitle} — ${sourceFilename}` });
      await expect(phoneSourcePicker).toHaveValue(uploadedDocumentId);
      await expect(first.getByText("Última versión disponible: 1", { exact: true })).toBeVisible();
      await expectNarrow(first);
    });

    await test.step("map, validate and authorize the first inventory import on the other browser", async () => {
      await second.goto(`/app/imports/new?lang=es-MX&sourceDocumentId=${randomUUID()}`);
      await expect(second.getByText("Esta hoja de cálculo no está disponible para importar", { exact: true })).toBeVisible();
      await expect(second.getByRole("button", { name: "Inicia la importación", exact: true })).toBeDisabled();
      await second.getByRole("link", { name: "Explora los archivos de origen", exact: true }).click();
      await expect(second).toHaveURL(`${baseURL}/app/imports/new?lang=es-MX`);
      await expect(second.locator("#import-type")).toHaveValue("portfolio");
      const sourcePicker = second.getByLabel("Hoja de cálculo aprobada por el análisis", { exact: true });
      const [sourceDocumentId] = await sourcePicker.selectOption({ label: `${sourceTitle} — ${sourceFilename}` });
      expect(sourceDocumentId).toBe(uploadedDocumentId);
      await expect(second.getByText("Última versión disponible: 1", { exact: true })).toBeVisible();
      await second.getByRole("link", { name: "Abre solo este archivo", exact: true }).click();
      await expect(second).toHaveURL(`${baseURL}/app/imports/new?lang=es-MX&sourceDocumentId=${sourceDocumentId}`);
      await expect(sourcePicker).toHaveValue(sourceDocumentId);
      await expect(sourcePicker.getByRole("option")).toHaveCount(2);
      await second.getByRole("button", { name: "Inicia la importación", exact: true }).click();
      await expect(second).toHaveURL((url) => /^\/app\/imports\/[0-9a-f-]{36}$/.test(url.pathname) && url.searchParams.get("lang") === "es-MX");
      jobId = new URL(second.url()).pathname.split("/").at(-1)!;
      expect(jobId).toMatch(/^[0-9a-f-]{36}$/);
      await test.step("download only the exact job source after a later clean version exists", async () => {
        const source = nativeSql<{ organizationId: string; documentId: string }>(`
          select jsonb_build_object('organizationId',organization_id,'documentId',source_document_id)
          from public.import_jobs where id=${literal(jobId)}::uuid;`);
        expect(source.documentId).toBe(sourceDocumentId);
        const newerVersion = randomUUID();
        const newerFilename = "later-portfolio.csv";
        const newerBytes = Buffer.from(csv.toString("utf8").replaceAll(propertyName, "Synthetic later replacement"));
        const newerDigest = createHash("sha256").update(newerBytes).digest("hex");
        const newerPath = `organizations/${source.organizationId}/documents/${source.documentId}/${newerVersion}/${newerFilename}`;
        const uploaded = await admin.storage.from("private-documents").upload(newerPath, newerBytes, {
          contentType: "text/csv", upsert: false,
        });
        expect(uploaded.error).toBeNull();
        // Seed a later clean version only in the disposable fixture. The browser reads its downloads
        // using the operator's ordinary session and the documented private storage download route.
        expect(nativeSql<string>(`
          with inserted as (insert into public.document_versions
            (id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status,supersedes_version_id)
            values(${literal(newerVersion)}::uuid,${literal(source.organizationId)}::uuid,${literal(source.documentId)}::uuid,2,
              'private-documents',${literal(newerPath)},'text/csv',${newerBytes.length},${literal(newerDigest)},${literal(newerFilename)},${literal(actor)}::uuid,'clean',${literal(versionId)}::uuid)
            returning id)
          select to_json(id) from inserted;`)).toBe(newerVersion);

        const downloadPath = `/api/v1/documents/${source.documentId}/download`;
        const expectedSource = `${downloadPath}?versionId=${versionId}`;
        const original = second.getByRole("link", { name: "Descarga la versión original", exact: true });
        await expect(original).toHaveAttribute("href", expectedSource);
        async function checksumForDownload(path: string) {
          const link = await second.request.get(path, { maxRedirects: 0 });
          expect(link.status()).toBe(303);
          const storageUrl = new URL(link.headers().location);
          expect(storageUrl.origin).toBe(new URL(apiOrigin).origin);
          const file = await second.request.get(storageUrl.href, { maxRedirects: 0 });
          expect(file.ok()).toBe(true);
          return createHash("sha256").update(await file.body()).digest("hex");
        }
        expect(await checksumForDownload(downloadPath)).toBe(newerDigest);
        downloadedOriginalHash = await checksumForDownload((await original.getAttribute("href"))!);
        expect(downloadedOriginalHash).toBe(digest);
        expect(downloadedOriginalHash).not.toBe(newerDigest);
      });
      await expect(second.getByRole("heading", { name: "Asignación de columnas", exact: true })).toBeVisible();
      await second.getByText("Campos opcionales", { exact: true }).click();
      for (const [field, header] of Object.entries({
        propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City",
        subdivisionCode: "Province", postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit",
      })) {
        await second.locator(`#mapping-${field}`).selectOption(header);
      }
      await second.getByRole("button", { name: "Valida las filas", exact: true }).click();
      await expect(second.getByText("Huella digital de validación", { exact: true })).toBeVisible();
      expect(propertyCount()).toBe(0);
      await second.reload();
      await expect(second.locator("#mapping-propertyName")).toHaveValue("Property");
      await expect(second.getByRole("button", { name: "Guarda todo el lote", exact: true })).toBeEnabled();
      await expectNarrow(second);
      await second.screenshot({ path: testInfo.outputPath("768px-professional-import-ready.png"), fullPage: true });
    });

    await test.step("resume the exact saved validation from the command center on the other device", async () => {
      const readValidation = () => nativeSql<{
        jobs: number; properties: number; status: string; validationHash: string; sourceVersionId: string; committedAt: string | null;
      }>(`select jsonb_build_object(
        'jobs',(select count(*) from public.import_jobs i where i.organization_id=j.organization_id),
        'properties',(select count(*) from public.properties p where p.organization_id=j.organization_id),
        'status',j.status,'validationHash',j.validation_hash,'sourceVersionId',j.source_document_version_id,'committedAt',j.committed_at)
        from public.import_jobs j join public.organizations o on o.id=j.organization_id
        where j.id=${literal(jobId)}::uuid and o.slug=${literal(slug)} and j.created_by=${literal(actor)}::uuid;`);
      const validated = readValidation();
      expect(validated).toEqual({ jobs: 1, properties: 0, status: "ready", validationHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        sourceVersionId: versionId, committedAt: null });

      await first.goto("/app?lang=es-MX");
      await expect(first.getByRole("heading", { name: "Centro de operaciones", exact: true })).toBeVisible();
      await expect(first.getByRole("link", { name: "Configura tu portafolio", exact: true })).toBeVisible();
      const exactImport = first.getByRole("link", { name: "Revisa la importación validada", exact: true });
      await expect(exactImport).toHaveAttribute("href", `/app/imports/${jobId}?lang=es-MX`);
      await exactImport.press("Enter");
      await expect(first).toHaveURL(`${baseURL}/app/imports/${jobId}?lang=es-MX`);
      await expect(first.locator("#mapping-propertyName")).toHaveValue("Property");
      await expect(first.getByText(validated.validationHash, { exact: true })).toBeVisible();
      await expect(first.getByRole("link", { name: "Descarga la versión original", exact: true }))
        .toHaveAttribute("href", `/api/v1/documents/${uploadedDocumentId}/download?versionId=${versionId}`);
      await expect(first.getByRole("button", { name: "Guarda todo el lote", exact: true })).toBeEnabled();
      expect(readValidation()).toEqual(validated);
      await testInfo.attach("Professional first import dashboard recovery", { contentType: "application/json",
        body: JSON.stringify({ ...validated, jobId, locale: "es-MX", validationUnchanged: true }) });

      await first.getByRole("button", { name: "Guarda todo el lote", exact: true }).click();
      await expect(first.getByText("Se guardó el lote completo.", { exact: true })).toBeVisible();
      await first.getByRole("link", { name: "Abre el centro de operaciones", exact: true }).click();
      await expect(first).toHaveURL(`${baseURL}/app?lang=es-MX`);
      await expect(first.getByRole("heading", { name: "Centro de operaciones", exact: true })).toBeVisible();
      await expect(first.getByRole("option", { name: `${propertyName} · CAD`, exact: true })).toHaveCount(1);
      await expect(first.getByRole("link", { name: "Configura tu portafolio", exact: true })).toHaveCount(0);
      await expect(exactImport).toHaveCount(0);
    });

    await test.step("review optional team access for the first imported property and return without inviting anyone", async () => {
      const switcher = first.getByTestId("organization-switcher");
      const organizationId = await switcher.getAttribute("data-active-organization-id");
      if (!organizationId) throw new Error("Could not identify the selected professional workspace.");
      const teamSetup = first.getByRole("link", { name: "Abre la configuración del equipo (en inglés)", exact: true });
      const teamPath = `/settings/team?workspace=${organizationId}&lang=es-MX`;
      await expect(first.getByText("Configura tu equipo (opcional)", { exact: true })).toBeVisible();
      await expect(teamSetup).toHaveAttribute("href", teamPath);
      await expectNarrow(first);
      await teamSetup.press("Enter");
      await expect(first).toHaveURL(`${baseURL}${teamPath}`);
      await expect(first.getByRole("heading", { name: "Team and property access", exact: true })).toBeVisible();
      const propertyAccess = first.getByRole("group", { name: "Property access", exact: true });
      await expect(propertyAccess.getByRole("checkbox", { name: propertyName, exact: true })).toBeEnabled();
      await first.getByRole("link", { name: "Back to command center", exact: true }).press("Enter");
      await expect(first).toHaveURL(`${baseURL}/app?lang=es-MX`);
      await expect(switcher).toHaveAttribute("data-active-organization-id", organizationId);
      await expect(teamSetup).toBeVisible();
      await expect(first.getByRole("link", { name: "Configura tu portafolio", exact: true })).toHaveCount(0);
      await testInfo.attach("professional team setup after first import", {
        contentType: "application/json",
        body: JSON.stringify({ organizationId, locale: "es-MX", firstPropertyScopeAvailable: true,
          optional: true, inventorySetupFinished: true }),
      });
    });

    await test.step("deliberately record ownership for the first imported property without inviting anyone", async () => {
      const switcher = first.getByTestId("organization-switcher");
      const organizationId = await switcher.getAttribute("data-active-organization-id");
      const propertyId = await first.getByRole("option", { name: `${propertyName} · CAD`, exact: true }).getAttribute("value");
      if (!organizationId || !propertyId) throw new Error("Could not identify the exact first imported property and workspace.");

      const ownerName = `Synthetic portfolio owner ${nonce}`;
      const { ownerEntityId, status } = nativeSql<{ ownerEntityId: string; status: string }>(`
        begin;
        set local role authenticated;
        set local request.jwt.claim.sub=${literal(actor)};
        select public.create_owner_entity(${literal(organizationId)}::uuid,${literal(ownerName)},'person',null,null,
          ${literal(randomUUID())});
        commit;
      `);
      expect(status).toBe("active");
      const query = new URLSearchParams({ setupWorkspace: organizationId, setupProperty: propertyId, lang: "es-MX" });
      const directoryPath = `/app/owners?${query}`;
      const ownerPath = `/app/owners/${ownerEntityId}`;
      const detailPath = `${ownerPath}?${query}`;
      const setupLink = first.getByRole("link", { name: "Abre la configuración de propietarios (en inglés)", exact: true });
      await expect(setupLink).toHaveAttribute("href", directoryPath);
      await setupLink.press("Enter");
      await expect(first).toHaveURL(`${baseURL}${directoryPath}`);
      await expect(first.getByRole("heading", { name: "Owners", exact: true })).toBeVisible();
      await expect(first.getByText("Set up property ownership", { exact: true })).toBeVisible();
      await expect(first.getByText(propertyName, { exact: true })).toBeVisible();
      const owner = first.getByRole("link", { name: new RegExp(ownerName) });
      await expect(owner).toHaveAttribute("href", detailPath);
      await owner.press("Enter");
      await expect(first).toHaveURL(`${baseURL}${detailPath}`);
      await expect(first.getByRole("heading", { name: ownerName, exact: true })).toBeVisible();
      await expectNarrow(first);

      const staleProperty = new URLSearchParams(query);
      staleProperty.set("setupProperty", randomUUID());
      await second.goto(`${ownerPath}?${staleProperty}`);
      await expect(second.getByText("Property ownership setup unavailable", { exact: true })).toBeVisible();
      await expect(second.getByRole("button", { name: "Add interest", exact: true })).toHaveCount(0);
      const staleWorkspace = new URLSearchParams(query);
      staleWorkspace.set("setupWorkspace", randomUUID());
      await second.goto(`/app/owners?${staleWorkspace}`);
      await expect(second).toHaveURL(`${baseURL}/app?lang=es-MX`);

      const property = first.getByRole("combobox", { name: "Property", exact: true });
      const share = first.getByLabel("Share (%)", { exact: true });
      const from = first.getByLabel("Effective from", { exact: true });
      const to = first.getByLabel("Effective to (optional)", { exact: true });
      const add = first.getByRole("button", { name: "Add interest", exact: true });
      await expect(property).toHaveValue(propertyId);
      await expect(property).toBeDisabled();
      await expect(share).toHaveValue("");
      await expect(from).toHaveValue("");
      await expect(to).toHaveValue("");
      await expect(add).toBeDisabled();

      const readOwnership = () => nativeSql<{ interests: unknown[]; invitations: number; portalRelationships: number; notificationJobs: number }>(`
        select jsonb_build_object(
          'interests',coalesce((select jsonb_agg(jsonb_build_object('propertyId',i.property_id,'ownerEntityId',i.owner_entity_id,
            'fraction',i.ownership_fraction,'effectiveFrom',i.effective_from,'effectiveTo',i.effective_to))
            from public.ownership_interests i where i.organization_id=o.id),'[]'::jsonb),
          'invitations',(select count(*) from public.invitations i where i.organization_id=o.id),
          'portalRelationships',(select count(*) from public.user_relationships r where r.organization_id=o.id),
          'notificationJobs',(select count(*) from private.notification_jobs n where n.organization_id=o.id))
        from public.organizations o where o.id=${literal(organizationId)}::uuid and o.slug=${literal(slug)};
      `);
      const noDelivery = { invitations: 0, portalRelationships: 0, notificationJobs: 0 };
      expect(readOwnership()).toEqual({ interests: [], ...noDelivery });
      const effectiveFrom = "2025-01-01";
      await share.fill("100");
      await expect(add).toBeDisabled();
      await from.fill(effectiveFrom);
      const posted = first.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/ownership-interests"
        && response.request().method() === "POST");
      await add.press("Enter");
      const response = await posted;
      expect(response.status()).toBe(201);
      expect(response.request().postDataJSON()).toEqual({ organizationId, propertyId, ownerEntityId, ownershipFraction: 1, effectiveFrom });
      await expect(first.getByText("Property ownership recorded", { exact: true })).toBeVisible();
      await expect(first.getByRole("heading", { name: propertyName, exact: true })).toBeVisible();
      await expect(add).toHaveCount(0);
      await first.getByRole("link", { name: "Return to command center", exact: true }).press("Enter");
      await expect(first).toHaveURL(`${baseURL}/app?lang=es-MX`);
      await expect(switcher).toHaveAttribute("data-active-organization-id", organizationId);

      const persisted = readOwnership();
      expect(persisted).toEqual({ interests: [{ propertyId, ownerEntityId, fraction: 1, effectiveFrom, effectiveTo: null }], ...noDelivery });
      await testInfo.attach("professional ownership setup after first import", {
        contentType: "application/json",
        body: JSON.stringify({ organizationId, propertyId, locale: "es-MX", existingOwnerExplicitlySelected: true,
          exactPropertyPreselected: true, stalePropertyRejected: true, staleWorkspaceRejected: true,
          shareAndDatesInitiallyBlank: true, exactInterestRecorded: true, returnedToCommandCenter: true,
          interestCount: persisted.interests.length, invitations: persisted.invitations,
          portalRelationships: persisted.portalRelationships, notificationJobs: persisted.notificationJobs }),
      });
    });

    await test.step("review payment availability for the exact imported book without calling Stripe", async () => {
      const { organizationId, bookId, operatingEntityId, entityName, currency } = nativeSql<{
        organizationId: string; bookId: string; operatingEntityId: string; entityName: string; currency: string;
      }>(`select jsonb_build_object('organizationId',o.id,'bookId',b.id,'operatingEntityId',e.id,
          'entityName',e.display_name,'currency',b.functional_currency_code)
        from public.organizations o join public.properties p on p.organization_id=o.id
        join public.accounting_books b on b.organization_id=o.id and b.id=p.accounting_book_id and b.operating_entity_id=p.operating_entity_id
        join public.operating_entities e on e.organization_id=o.id and e.id=b.operating_entity_id
        where o.slug=${literal(slug)} and p.name=${literal(propertyName)};`);
      expect(entityName).toBe("Synthetic Operations");
      expect(currency).toBe("CAD");

      const readEffects = () => nativeSql<{ connections: number; payments: number; attempts: number; webhooks: number }>(`
        select jsonb_build_object(
          'connections',(select count(*) from public.provider_connections c where c.organization_id=o.id),
          'payments',(select count(*) from public.payments p where p.organization_id=o.id),
          'attempts',(select count(*) from public.payment_attempts a where a.organization_id=o.id),
          'webhooks',(select count(*) from private.provider_webhook_events w where w.organization_id=o.id))
        from public.organizations o where o.id=${literal(organizationId)}::uuid and o.slug=${literal(slug)};`);
      const before = readEffects();
      expect(before).toEqual({ connections: 0, payments: 0, attempts: 0, webhooks: 0 });

      let providerRequests = 0;
      const trackProviderRequest = (request: Request) => {
        const url = new URL(request.url());
        if (url.hostname === "stripe.com" || url.hostname.endsWith(".stripe.com")
          || url.pathname.startsWith("/api/v1/payment-connections/stripe/")) providerRequests += 1;
      };
      phone.on("request", trackProviderRequest);
      tablet.on("request", trackProviderRequest);
      try {
        const switcher = first.getByTestId("organization-switcher");
        const payments = first.getByRole("link", { name: "Abre la configuración de pagos", exact: true });
        const query = new URLSearchParams({ workspace: organizationId, entity: operatingEntityId, lang: "es-MX" });
        const paymentPath = `/settings/payments?${query}`;
        await expect(switcher).toHaveAttribute("data-active-organization-id", organizationId);
        await expect(payments).toHaveAttribute("href", paymentPath);
        await payments.press("Enter");
        await expect(first).toHaveURL(`${baseURL}${paymentPath}`);
        await expect(first.getByRole("heading", { name: "Conexión de pagos", exact: true })).toBeVisible();
        await expect(first.getByText(entityName, { exact: true })).toBeVisible();
        await expect(first.getByText("Sin conectar", { exact: true })).toBeVisible();
        await expect(first.getByText("Stripe no está configurado en este entorno", { exact: true })).toBeVisible();
        await expect(first.getByRole("button", { name: /Conecta Stripe|Actualiza el estado de Stripe/ })).toHaveCount(0);
        await expect(first.getByRole("link", { name: "Verifica con MFA", exact: true })).toHaveCount(0);
        await expectNarrow(first);

        const unavailable = new URLSearchParams(query);
        unavailable.set("entity", randomUUID());
        await second.goto(`/settings/payments?${unavailable}`);
        await expect(second).toHaveURL(`${baseURL}/settings/payments?${unavailable}`);
        await expect(second.getByText("Esta conexión de pagos no está disponible", { exact: true })).toBeVisible();
        await expect(second.getByText("Stripe Connect", { exact: true })).toHaveCount(0);
        await expect(second.getByText(entityName, { exact: true })).toHaveCount(0);

        const stale = new URLSearchParams(query);
        stale.set("workspace", randomUUID());
        await second.goto(`/settings/payments?${stale}`);
        await expect(second).toHaveURL(`${baseURL}/app?lang=es-MX`);
        await expect(second.getByTestId("organization-switcher")).toHaveAttribute("data-active-organization-id", organizationId);

        const back = first.getByRole("link", { name: "Vuelve al centro de operaciones", exact: true });
        await expect(back).toHaveAttribute("href", "/app?lang=es-MX");
        await back.press("Enter");
        await expect(first).toHaveURL(`${baseURL}/app?lang=es-MX`);
        await expect(first.getByRole("heading", { name: "Centro de operaciones", exact: true })).toBeVisible();
        await expect(switcher).toHaveAttribute("data-active-organization-id", organizationId);
        await expect(payments).toHaveAttribute("href", paymentPath);
        expect(providerRequests).toBe(0);
        expect(readEffects()).toEqual(before);
        await testInfo.attach("professional payment setup after first import", {
          contentType: "application/json",
          body: JSON.stringify({ organizationId, bookId, operatingEntityId, locale: "es-MX", exactImportedBookEntity: true,
            disconnectedStatusShown: true, unconfiguredStripeShown: true, providerActionsUnavailable: true, fakeEntityUnavailable: true,
            staleWorkspaceRejected: true, returnedToSameWorkspace: true, providerRequests, providerStateUnchanged: true }),
        });
      } finally {
        phone.off("request", trackProviderRequest);
        tablet.off("request", trackProviderRequest);
      }
    });

    await test.step("retry unavailable setup progress without losing the live dashboard scope", async () => {
      const scopes = first.getByRole("region", { name: "Filtros del centro de operaciones" });
      const property = scopes.getByRole("combobox", { name: "Propiedad", exact: true });
      const book = scopes.getByRole("combobox", { name: "Libro contable / moneda", exact: true });
      const [propertyId] = await property.selectOption({ label: `${propertyName} · CAD` });
      const [bookId] = await book.selectOption({ label: "Canada operating book · CAD" });
      const now = Date.now();
      const date = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString().slice(0, 10);
      const from = date(14);
      const to = date(7);
      const selected = { lang: "es-MX", propertyId, bookId, from, to };
      await scopes.getByLabel("Desde").fill(from);
      await scopes.getByLabel("Hasta").fill(to);
      await scopes.getByRole("button", { name: "Aplica los filtros", exact: true }).click();
      const matchesScope = (url: URL) => url.pathname === "/app"
        && Object.entries(selected).every(([name, value]) => url.searchParams.get(name) === value);
      await expect(first).toHaveURL(matchesScope);

      async function expectScopedDashboard() {
        await expect(first.getByRole("heading", { name: "Centro de operaciones", exact: true })).toBeVisible();
        await expect(first.getByText(workspaceName, { exact: true }).filter({ visible: true }).first()).toBeVisible();
        await expect(scopes.getByText("1 propiedad incluida", { exact: true })).toBeVisible();
        await expect(property).toHaveValue(propertyId);
        await expect(book).toHaveValue(bookId);
        await expect(scopes.getByLabel("Desde")).toHaveValue(from);
        await expect(scopes.getByLabel("Hasta")).toHaveValue(to);
      }
      await expectScopedDashboard();

      const notice = first.getByRole("alert").filter({ hasText: "No se pudo consultar el avance de la configuración" });
      const retry = notice.getByRole("link", { name: "Vuelve a cargar el avance de la configuración", exact: true });
      await withSetupReadUnavailable("public.properties", async () => {
        await first.reload();
        await expect(notice).toBeVisible();
        await expectScopedDashboard();
        const retryURL = new URL((await retry.getAttribute("href"))!, baseURL);
        expect(retryURL.pathname).toBe("/app");
        expect(Object.fromEntries(retryURL.searchParams)).toEqual(selected);
      });

      const reloaded = first.waitForRequest((request) => request.isNavigationRequest() && request.method() === "GET"
        && matchesScope(new URL(request.url())));
      await retry.press("Enter");
      await reloaded;
      await expect(notice).toHaveCount(0);
      await expectScopedDashboard();
      await expect(first.getByRole("link", { name: "Configura tu portafolio", exact: true })).toHaveCount(0);
      await testInfo.attach("professional dashboard setup progress recovery", {
        contentType: "application/json",
        body: JSON.stringify({ ...selected, directReadDenied: true, dashboardAvailable: true, scopePreserved: true,
          originalAclRestored: true, setupProgressRecovered: true, propertyCount: 1 }),
      });
    });

    await test.step("read back the actor-scoped Pro intent, Growth trial, exact source version and import receipt", async () => {
      const readback = nativeSql<Record<string, unknown>>(`
        select jsonb_build_object(
          'workspacePath', o.customer_path, 'country', o.headquarters_country_code, 'workspaceLocale', o.default_locale,
          'currentPlan', s.plan_code, 'subscriptionStatus', s.status, 'priceBook', s.country_price_book,
          'pricingPreference', jsonb_build_object('plan', intent.intended_plan, 'period', intent.billing_period, 'country', intent.price_book),
          'bookCurrency', b.functional_currency_code, 'bookDraftConsumed', setup.draft='{}'::jsonb and setup.operation_receipt is not null,
          'importStatus', j.status, 'importKind', j.import_type, 'validated', j.validation_hash is not null, 'committed', j.committed_at is not null,
          'exactSourceVersion', j.source_document_version_id=${literal(versionId)}::uuid,
          'sourceUploadStatus', dv.upload_status, 'sourceChecksumMatches', dv.sha256_hex=${literal(digest)},
          'properties', (select count(*) from public.properties p where p.organization_id=o.id),
          'units', (select count(*) from public.units u where u.organization_id=o.id),
          'importAudit', (select count(*) from audit.audit_events a where a.organization_id=o.id
            and a.action_code='import.committed' and a.actor_user_id=${literal(actor)}::uuid),
          'tenancies', (select count(*) from public.tenancies t where t.organization_id=o.id),
          'charges', (select count(*) from public.charges c where c.organization_id=o.id),
          'invitations', (select count(*) from public.invitations i where i.organization_id=o.id),
          'notificationJobs', (select count(*) from private.notification_jobs n where n.organization_id=o.id)
        )
        from public.organizations o
        join private.signup_pricing_intents intent on intent.organization_id=o.id and intent.actor_user_id=${literal(actor)}::uuid
        join public.organization_subscriptions s on s.organization_id=o.id
        join private.workspace_book_setup setup on setup.organization_id=o.id
        join public.accounting_books b on b.organization_id=o.id
        join public.import_jobs j on j.organization_id=o.id and j.id=${literal(jobId)}::uuid
        join public.document_versions dv on dv.organization_id=o.id and dv.id=j.source_document_version_id
        where o.slug=${literal(slug)};
      `);
      expect(readback).toMatchObject({
        workspacePath: "property_manager", country: "CA", workspaceLocale: "en-CA", currentPlan: "growth", subscriptionStatus: "trialing", priceBook: "CA",
        pricingPreference: { plan: "pro", period: "annual", country: "CA" },
        bookCurrency: "CAD", bookDraftConsumed: true, importStatus: "completed", importKind: "portfolio",
        validated: true, committed: true, exactSourceVersion: true, sourceUploadStatus: "clean", sourceChecksumMatches: true,
        properties: 1, units: 2, importAudit: 1, tenancies: 0, charges: 0, invitations: 0, notificationJobs: 0,
      });
      const evidencePath = testInfo.outputPath("professional-db-readback.json");
      await writeFile(evidencePath, `${JSON.stringify({ ...readback, originalDownloadMatchedAfterReplacement: downloadedOriginalHash === digest }, null, 2)}\n`);
      await testInfo.attach("native professional readback", { path: evidencePath, contentType: "application/json" });
    });
  } finally {
    await phone.close();
    await tablet.close();
  }
});
