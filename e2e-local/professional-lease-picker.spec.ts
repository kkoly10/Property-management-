import { expect, test, type Locator, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { syntheticPdf } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const database = process.env.CRECY_PROFESSIONAL_LEASE_PICKER_E2E_DB_URL!;
const recordPath = "/app/leases/record";
const optionsPath = "/api/v1/tenancies/existing-lease-options";
const q = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function requireLoopback() {
  const source = new URL(api);
  const db = new URL(database);
  if (source.hostname !== "127.0.0.1" || source.protocol !== "http:" || source.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN
    || db.hostname !== "127.0.0.1" || db.protocol !== "postgresql:" || db.pathname !== "/postgres") {
    throw new Error("Lease option qualification requires the selected disposable loopback stack.");
  }
}

function nativeSql<T>(statement: string): T {
  requireLoopback();
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error("Disposable PostgreSQL command failed. " + (result.stderr?.trim() || "No response."));
  return JSON.parse(result.stdout.trim() || "null") as T;
}

const choices = (label: string) => Array.from({ length: 28 }, (_, index) => ({
  id: randomUUID(), name: label + String(index + 1).padStart(2, "0"),
}));
const visibleValues = (select: Locator) => select.locator('option:not([value=""])').evaluateAll(
  (options) => options.map((option) => (option as HTMLOptionElement).value),
);

async function expectPage(select: Locator, rows: string[]) {
  await expect(select.locator('option:not([value=""])')).toHaveCount(rows.length);
  expect(await visibleValues(select)).toEqual(rows);
}

async function optionResponse(page: Page, kind: "properties" | "units" | "documents", action: () => Promise<void>) {
  const pending = page.waitForResponse((response) => {
    const request = response.request();
    return new URL(request.url()).pathname === optionsPath && request.method() === "POST" && request.postDataJSON().kind === kind;
  });
  await action();
  const response = await pending;
  expect(response.ok()).toBe(true);
  return {
    request: response.request().postDataJSON(),
    body: await response.json() as { total: number; items: { id: string; versionId?: string }[]; nextId: string | null },
  };
}

function sourcePath(propertyId: string, unitId: string, versionId: string) {
  return recordPath + "?" + new URLSearchParams({ propertyId, unitId, versionId });
}

test("a scoped professional recovers an exact older lease selection across bounded pickers", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3259");
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const service = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const password = "local-picker-" + randomUUID();
  async function identity(role: string) {
    const email = "picker-" + role + "-" + nonce + "@example.invalid";
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user?.email_confirmed_at) throw new Error("Could not create the disposable operator.");
    return { id: data.user.id, email };
  }
  const [owner, operator] = await Promise.all([identity("owner"), identity("scoped")]);
  const { organizationId } = nativeSql<{ organizationId: string }>(`set role service_role; select public.create_organization_as_actor(
    ${q(owner.id)},'Synthetic picker portfolio',${q("picker-" + nonce)},'property_manager','US','en-US','UTC',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${q(randomUUID())});`);
  const org = q(organizationId);
  const [entity, book, membership] = Array.from({ length: 3 }, () => q(randomUUID()));
  const property = { id: randomUUID(), name: "ZZ Target property" };
  const unit = { id: randomUUID(), name: "ZZ-Target" };
  const forbiddenProperty = { id: randomUUID(), name: "A Off-scope property" };
  const properties = [...choices("A Property "), property];
  const units = [...choices("A-"), unit];
  const files = choices("A PDF ").map((item) => ({ ...item, versionId: randomUUID() }));
  const selected = { id: randomUUID(), versionId: randomUUID(), name: "ZZ Exact signed lease" };
  const neighbor = { id: randomUUID(), versionId: randomUUID(), name: "Neighboring unit signed lease" };
  const replacement = randomUUID();
  const oldPdf = syntheticPdf("exact original fixture " + nonce);
  const newPdf = syntheticPdf("exact replacement fixture " + nonce);
  const originalName = "exact-original.pdf";
  const replacementName = "exact-replacement.pdf";
  const storagePath = (version: string, filename: string) => "organizations/" + organizationId + "/unit/" + unit.id + "/" + version + "/" + filename;
  const originalPath = storagePath(selected.versionId, originalName);
  const replacementPath = storagePath(replacement, replacementName);
  const originalUpload = await service.storage.from("private-documents").upload(originalPath, oldPdf, { contentType: "application/pdf" });
  expect(originalUpload.error).toBeNull();

  nativeSql(`begin;
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,created_by)
      values(${entity},${org},'Synthetic picker entity','Synthetic picker entity','US','company',${q(owner.id)});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${book},${org},${entity},'Picker book','USD');
    insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      name,property_type,country_code,address_line1,time_zone,status)
      select ids.id,${org},${entity},${book},(select id from public.country_profiles where code='US_NATIONAL'),
        ids.name,'multifamily','US','19 Fixture Lane','UTC','active'
      from (values ${[...properties, forbiddenProperty].map((row) => "(" + q(row.id) + "::uuid," + q(row.name) + ")").join(",")}) ids(id,name);
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values(${membership},${org},${q(operator.id)},'property_manager','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values ${properties.map((row) => "(" + org + "," + membership + "," + q(row.id) + ")").join(",")};
    insert into public.units(id,organization_id,property_id,unit_code)
      values ${units.map((row) => "(" + q(row.id) + "," + org + "," + q(property.id) + "," + q(row.name) + ")").join(",")};
    insert into public.documents(id,organization_id,property_id,unit_id,document_type,title)
      values ${[...files, selected, neighbor].map((row) =>
        `(${q(row.id)},${org},${q(property.id)},${q(row === neighbor ? units[0].id : unit.id)},'signed_lease',${q(row.name)})`).join(",")};
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status)
      values ${[...files, selected, neighbor].map((row) => `(${q(row.versionId)},${org},${q(row.id)},1,'private-documents',
        ${q(row === selected ? originalPath : "fixture/" + row.versionId + ".pdf")},'application/pdf',${oldPdf.length},${q(hash(oldPdf))},
        ${q(row === selected ? originalName : "fixture.pdf")},'clean')`).join(",")};
    commit;`);
  const effects = () => nativeSql<Record<string, number>>(`begin read only;
    select jsonb_build_object('leases',(select count(*) from public.leases where organization_id=${org}),
      'tenancies',(select count(*) from public.tenancies where organization_id=${org}),
      'households',(select count(*) from public.households where organization_id=${org}),
      'schedules',(select count(*) from public.charge_schedules where organization_id=${org}),
      'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
      'invitations',(select count(*) from public.invitations where organization_id=${org}),
      'stripeConnections',(select count(*) from public.provider_connections),
      'paymentWebhooks',(select count(*) from private.provider_webhook_events),
      'billingWebhooks',(select count(*) from private.platform_billing_events),
      'mailEvents',(select count(*) from private.resend_notification_events),
      'notificationDeliveries',(select count(*) from private.notification_deliveries));
    commit;`);
  const before = effects();
  expect(before).toMatchObject({ leases: 0, tenancies: 0, households: 0, schedules: 0, journals: 0, invitations: 0 });
  const allowed = new Set([baseURL, new URL(api).origin]);
  await page.route("**/*", (route) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, operator.email, password, recordPath);

  const propertySelect = page.getByLabel("Property", { exact: true });
  const unitSelect = page.getByLabel("Unit", { exact: true });
  const documentSelect = page.getByLabel("Scanned signed lease version", { exact: true });
  const load = (select: Locator) => select.locator("..").getByRole("button", { name: /^Load more/ }).click();
  const downloadLink = page.getByRole("link", { name: "Download selected PDF", exact: true });
  const reviewButton = page.getByRole("button", { name: "Review tenancy", exact: true });

  await test.step("page all three bounded controls and keep exact selections in the URL", async () => {
    const propertyIds = properties.map((row) => row.id);
    const unitIds = units.map((row) => row.id);
    const documentIds = [...files, selected].map((row) => row.versionId);
    await expectPage(propertySelect, propertyIds.slice(0, 25));
    const moreProperties = await optionResponse(page, "properties", () => load(propertySelect));
    expect(moreProperties.request).toMatchObject({ organizationId, afterId: propertyIds[24] });
    expect(moreProperties.body).toMatchObject({ total: 29, nextId: null });
    expect(moreProperties.body.items.map(({ id }) => id)).toEqual(propertyIds.slice(25));
    await propertySelect.selectOption(property.id);
    await expectPage(unitSelect, unitIds.slice(0, 25));
    await expect(documentSelect).toBeDisabled();
    const moreUnits = await optionResponse(page, "units", () => load(unitSelect));
    expect(moreUnits.request).toMatchObject({ organizationId, propertyId: property.id, afterId: unitIds[24] });
    expect(moreUnits.body.items.map(({ id }) => id)).toEqual(unitIds.slice(25));
    await unitSelect.selectOption(unit.id);
    await expectPage(documentSelect, documentIds.slice(0, 25));
    const moreDocuments = await optionResponse(page, "documents", () => load(documentSelect));
    expect(moreDocuments.request).toMatchObject({ organizationId, propertyId: property.id, unitId: unit.id, afterId: documentIds[24] });
    expect(moreDocuments.body.items.map(({ versionId }) => versionId)).toEqual(documentIds.slice(25));
    await documentSelect.selectOption(selected.versionId);
    await expect(page).toHaveURL(sourcePath(property.id, unit.id, selected.versionId));
  });

  async function verifyDownload(versionId: string, bytes: Buffer) {
    const href = "/api/v1/documents/" + selected.id + "/download?versionId=" + versionId;
    await expect(downloadLink).toHaveAttribute("href", href);
    const signed = await page.request.get(href, { maxRedirects: 0 });
    expect(signed.status()).toBe(303);
    const location = new URL(signed.headers().location);
    expect(location.origin).toBe(new URL(api).origin);
    const response = await page.request.get(location.href, { maxRedirects: 0 });
    expect(response.ok()).toBe(true);
    expect(await response.body()).toEqual(bytes);
  }

  await test.step("reopen the exact late choices and recover the saved draft after superseding a PDF", async () => {
    const original = sourcePath(property.id, unit.id, selected.versionId);
    await page.getByLabel("Household display name", { exact: true }).fill("Synthetic preserved household");
    await page.locator("#rent-amount").fill("1234.00");
    const search = page.getByRole("searchbox", { name: "Search scanned signed lease version", exact: true });
    await search.fill("A PDF 01");
    const filtered = await optionResponse(page, "documents", () => search.press("Enter"));
    expect(filtered.request).toMatchObject({ query: "A PDF 01", selectedId: selected.versionId });
    expect(filtered.body.total).toBe(1);
    await expect(documentSelect).toHaveValue(selected.versionId);
    await expect(page.locator("#rent-amount")).toHaveValue("1234.00");
    await expect(page).toHaveURL(original);

    await page.goto(original);
    await expect(propertySelect).toHaveValue(property.id);
    await expect(unitSelect).toHaveValue(unit.id);
    await expect(documentSelect).toHaveValue(selected.versionId);
    await verifyDownload(selected.versionId, oldPdf);

    const upload = await service.storage.from("private-documents").upload(replacementPath, newPdf, { contentType: "application/pdf" });
    expect(upload.error).toBeNull();
    // Seed the next clean version for the picker. Scanner behavior has a separate fixture.
    nativeSql(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status,supersedes_version_id)
      values(${q(replacement)},${org},${q(selected.id)},2,'private-documents',${q(replacementPath)},'application/pdf',${newPdf.length},
        ${q(hash(newPdf))},${q(replacementName)},'clean',${q(selected.versionId)});`);
    await page.reload();
    await expect(page.getByText("The requested signed PDF version is unavailable. Choose the current scanned version.", { exact: true })).toBeVisible();
    await expect(propertySelect).toHaveValue(property.id);
    await expect(unitSelect).toHaveValue(unit.id);
    await expect(documentSelect).toHaveValue("");
    await expect(downloadLink).toHaveCount(0);
    await expect(reviewButton).toBeDisabled();

    await page.goto(recordPath);
    await page.getByRole("button", { name: "Resume saved draft", exact: true }).click();
    await expect(page.getByLabel("Household display name", { exact: true })).toHaveValue("Synthetic preserved household");
    await expect(page.locator("#rent-amount")).toHaveValue("1234.00");
    await expect(documentSelect).toHaveValue("");
    await search.fill(replacementName);
    await optionResponse(page, "documents", () => search.press("Enter"));
    await expectPage(documentSelect, [replacement]);
    await documentSelect.selectOption(replacement);
    await expect(page).toHaveURL(sourcePath(property.id, unit.id, replacement));
    await verifyDownload(replacement, newPdf);
    await expect(page.locator("#rent-amount")).toHaveValue("1234.00");
    await expect(reviewButton).toBeEnabled();
  });

  await test.step("deny a neighboring PDF and off-scope property", async () => {
    await page.goto(sourcePath(property.id, unit.id, neighbor.versionId));
    await expect(documentSelect).toHaveValue("");
    await expect(page.getByText("The requested signed PDF version is unavailable. Choose the current scanned version.", { exact: true })).toBeVisible();
    await expect(downloadLink).toHaveCount(0);
    await page.goto(recordPath + "?propertyId=" + forbiddenProperty.id);
    await expect(page.getByText("The requested property is unavailable. Choose a property to continue.", { exact: true })).toBeVisible();
    await expect(propertySelect).toHaveValue("");
    await expect(propertySelect.locator('option[value="' + forbiddenProperty.id + '"]')).toHaveCount(0);
    await expect(unitSelect).toBeDisabled();
    await expect(reviewButton).toBeDisabled();
  });

  const after = effects();
  expect(after).toEqual(before);
  await testInfo.attach("scoped lease picker readback", {
    body: JSON.stringify({ scopedOptions: { properties: 29, units: 29, documents: 29 }, firstPageSize: 25,
      propertyId: property.id, unitId: unit.id, documentId: selected.id,
      original: { versionId: selected.versionId, sha256: hash(oldPdf) }, replacement: { versionId: replacement, sha256: hash(newPdf) },
      samePropertyNeighborDenied: true, offScopePropertyDenied: true, unchangedActivity: after }, null, 2),
    contentType: "application/json",
  });
});
