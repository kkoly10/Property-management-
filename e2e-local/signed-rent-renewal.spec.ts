import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test, type Route } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { signIn } from "./maintenance-fixture";

const priorZone = "Etc/GMT+12";
const effectiveZone = "Pacific/Kiritimati";
const originalRent = 125000;
const signedRent = 137500;
const closurePath = "/settings/organization-closure";
const blockerPath = closurePath + "/renewals";
const blockerLabel = "Signed renewals awaiting application";

function localSql(statement: string) {
  const database = new URL(process.env.CRECY_SIGNED_RENEWAL_E2E_DB_URL ?? "postgresql://invalid.local/test");
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  if (database.hostname !== "127.0.0.1" || database.protocol !== "postgresql:" || database.pathname !== "/postgres"
    || api.hostname !== "127.0.0.1" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Signed renewal qualification requires its disposable loopback stack.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return result.stdout.trim();
}

const read = <T>(sql: string) => JSON.parse(localSql(sql)) as T;
const service = <T>(call: string) => read<T>(`set role service_role; select public.${call};`);
const asOwner = <T>(actor: string, call: string) => read<T>(
  `set role authenticated; set request.jwt.claim.sub=${quote(actor)}; select public.${call};`,
);
const idempotencyKey = () => quote(randomUUID());

function syntheticPdf(title: string) {
  let content = `%PDF-1.4\n% Synthetic ${title}\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
  const offsets = objects.map((object, index) => {
    const offset = String(Buffer.byteLength(content)).padStart(10, "0");
    content += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset + " 00000 n ";
  });
  return Buffer.from(`${content}xref\n0 4\n0000000000 65535 f \n${offsets.join("\n")}\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(content)}\n%%EOF\n`);
}

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = secret.toUpperCase().trim().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(normalized)) throw new Error("Invalid synthetic authenticator secret.");
  const bits = [...normalized].map((letter) => alphabet.indexOf(letter).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  return String((digest.readUInt32BE(digest[digest.length - 1] & 15) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

test("an MFA-verified owner applies the exact externally signed rent on the property effective date", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://localhost:3238");
  const postgres = localSql("show server_version;");
  expect(postgres).toMatch(/^17\./);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const email = `renewal-fixture-${nonce}@example.invalid`;
  const password = `fixture-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (!created.data.user?.email_confirmed_at || created.error) throw new Error("The disposable owner identity was unavailable.");
  const owner = created.data.user.id;
  const command = <T>(call: string) => asOwner<T>(owner, call);

  const { organizationId } = service<{ organizationId: string }>(`create_organization_as_actor(
    ${quote(owner)},${quote("Signed renewal " + nonce)},${quote("renewal-" + nonce)},'property_manager','US','en-US',${quote(priorZone)},
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${idempotencyKey()})`);
  const org = quote(organizationId);
  const staffEmail = `renewal-staff-${nonce}@example.invalid`;
  const staff = await admin.auth.admin.createUser({ email: staffEmail, password, email_confirm: true });
  if (!staff.data.user?.email_confirmed_at || staff.error) throw new Error("The disposable staff identity was unavailable.");
  localSql(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${org},${quote(staff.data.user.id)},'org_admin','active');`);
  const book = command<{ operatingEntityId: string; accountingBookId: string }>(`create_operating_entity_and_book(
    ${org},'Synthetic renewal LLC','Synthetic renewal','US','company','USD','Renewal book',${idempotencyKey()})`);
  const { propertyId } = command<{ propertyId: string }>(`create_property(${org},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
    'US_NATIONAL','Synthetic renewal property','multifamily','90 Fixture Lane',null,'Richmond','VA','23220','US',${quote(priorZone)},${idempotencyKey()})`);
  const property = quote(propertyId);
  const { unitId } = command<{ unitId: string }>(`create_unit(${org},${property},null,'Renewal Suite','Apartment',1,1,750,${idempotencyKey()})`);
  const unit = quote(unitId);
  const [startsOn, oldEnd, effectiveOn, renewedEnd, oldCatchUp, beforeDay] = localSql(`select cutoff-14,cutoff-1,cutoff,cutoff+100,
    cutoff-7,(now() at time zone ${quote(priorZone)})::date from (select (now() at time zone ${quote(effectiveZone)})::date cutoff) d;`).split("|");
  expect(beforeDay < effectiveOn).toBe(true);

  async function storeSigned(title: string) {
    const bytes = syntheticPdf(title);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const grant = command<{ grantId: string; storageBucket: string; storagePath: string }>(`create_document_upload_grant(
      ${org},'unit',${unit},'signed_lease',${quote(title)},'signed-fixture.pdf','application/pdf',${bytes.length},${idempotencyKey()})`);
    const upload = await admin.storage.from(grant.storageBucket).upload(grant.storagePath, bytes, { contentType: "application/pdf" });
    expect(upload.error).toBeNull();
    const file = service<{ versionId: string; documentId: string }>(`finalize_document(
      ${quote(owner)},${quote(grant.grantId)},${quote(hash)},${idempotencyKey()})`);
    const run = `renewal-scan-${randomUUID()}`;
    const { jobs } = service<{ jobs: { documentScanJobId: string; documentVersionId: string }[] }>(
      `claim_document_scan_jobs(10,${quote(run)})`,
    );
    const job = jobs.find(({ documentVersionId }) => documentVersionId === file.versionId);
    if (!job) throw new Error("Missing synthetic signed-PDF scan job.");
    service(`complete_document_scan_attempt(${quote(job.documentScanJobId)},${quote(run)},'clean',
      ${quote(hash)},'connected_fixture',${idempotencyKey()})`);
    return { ...file, bytes, hash };
  }
  const prior = await storeSigned("Original signed term");
  const renewalTitle = "Externally signed rent change";
  const renewal = await storeSigned(renewalTitle);

  const household = { displayName: "Synthetic renewal household", members: [
    { firstName: "Synthetic", lastName: "Resident", email: `rent-renewal-resident-${nonce}@example.invalid`,
      primaryContact: true, financiallyResponsible: true },
  ] };
  const lease = { source: "operator_supplied", startDate: startsOn, endDate: oldEnd,
    rentAmountMinor: originalRent, currencyCode: "USD", rentFrequency: "weekly",
    signedDocumentId: prior.documentId, signedDocumentVersionId: prior.versionId };
  const active = command<{ tenancyId: string; leaseId: string; householdId: string; receivableAccountId: string; chargeScheduleId: string; possessionStatus: string }>(
    `activate_existing_lease(${org},${property},${unit},${quote(JSON.stringify(household))}::jsonb,
      ${quote(JSON.stringify(lease))}::jsonb,0,${quote(startsOn)},${idempotencyKey()})`,
  );
  expect(active.possessionStatus).toBe("active");
  const backlogCount = 104;
  const stale = read<{ documentId: string; versionId: string }>(`with added as (
    insert into public.documents(organization_id,property_id,unit_id,document_type,title,created_by)
    select ${org},${property},${unit},'signed_lease','A Renewal picker fixture '||lpad(n::text,3,'0'),${quote(owner)}
    from generate_series(1,${backlogCount}) as candidate(n) returning id,title
  ), versions as (
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    select ${org},id,1,'private-documents','renewal-picker-fixtures/'||id::text||'/fixture.pdf',
      'application/pdf',128,repeat('a',64),'fixture.pdf',${quote(owner)},'clean' from added returning id,document_id
  ) select jsonb_build_object('documentId',added.id,'versionId',versions.id)
    from added join versions on versions.document_id=added.id where added.title='A Renewal picker fixture 001';`);
  const tenancy = quote(active.tenancyId);
  const closeout = `/app/tenancies/${active.tenancyId}/closeout`;
  const path = `/app/tenancies/${active.tenancyId}/renewal`;
  const apiPath = `/api/v1/tenancies/${active.tenancyId}/renewal`;
  const download = `/api/v1/documents/${renewal.documentId}/download?versionId=${renewal.versionId}`;
  const capture = () => page.waitForResponse((response) => new URL(response.url()).pathname === apiPath && response.request().method() === "POST");
  const generate = (date: string, schedules: string[]) => service<{ generatedCount: number; chargeIds: string[] }>(
    `generate_recurring_charges(${quote(date)},array[${schedules.map(quote).join(",")}]::uuid[],${idempotencyKey()})`,
  );
  expect(generate(startsOn, [active.chargeScheduleId]).generatedCount).toBe(1);

  type Charge = { id: string; due_date: string; amount_minor: number; receivable_account_id: string; status: string };
  const chargeRows = () => read<Charge[]>(`select jsonb_agg(to_jsonb(c) order by c.due_date,c.id)
    from public.charges c where c.organization_id=${org} and c.tenancy_id=${tenancy};`);
  const oldTerms = () => read(`select jsonb_build_object('start',start_date,'end',end_date,'rent',rent_amount_minor,'cadence',rent_frequency,
    'proof',signed_document_version_id,'household',household_id) from public.leases where organization_id=${org} and id=${quote(active.leaseId)};`);
  const oldSchedule = () => read(`select to_jsonb(s) from public.charge_schedules s where organization_id=${org} and id=${quote(active.chargeScheduleId)};`);
  const baseline = { charges: chargeRows(), oldTerms: oldTerms(), schedule: oldSchedule() };
  expect(baseline.charges).toHaveLength(1);
  expect(baseline.charges[0]).toMatchObject({ amount_minor: originalRent, receivable_account_id: active.receivableAccountId, status: "open" });

  await test.step("verify the exact owner and MFA return through normal tenancy navigation", async () => {
    await signIn(page, email, password, closeout);
    await page.getByRole("link", { name: "Tenancy renewal" }).click();
    await expect(page).toHaveURL(path);
    await expect(page.getByText("$1,250.00 · weekly", { exact: true })).toBeVisible();
    await expect(page.getByText("First recurring charge in the renewed term")).toBeVisible();
    await expect(page.getByText(effectiveOn, { exact: true })).toHaveCount(2);
    await expect(page.getByLabel("Record a different rent from the signed renewal")).toHaveCount(0);
    await page.getByRole("link", { name: "Verify with MFA" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === path);

    await page.goto(blockerPath);
    await expect(page.getByRole("heading", { name: blockerLabel, exact: true })).toBeVisible();
    await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Review scheduled renewal", exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "Continue to security check", exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === blockerPath);
    await page.getByRole("button", { name: "Set up authenticator" }).click();
    await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
    const secret = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
    if (!secret) throw new Error("The synthetic authenticator enrollment secret was unavailable.");
    const remaining = 30_000 - Date.now() % 30_000;
    if (remaining < 1500) await sleep(remaining + 150);
    await page.getByLabel("Six-digit code").fill(authenticatorCode(secret));
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(blockerPath);
    await expect(page.getByText("No scheduled renewals to review.", { exact: true })).toBeVisible();
    await page.goto(path);
    await expect(page.getByLabel("Record a different rent from the signed renewal")).toBeVisible();
  });

  type Receipt = { tenancyId: string; renewalId: string; leaseId: string | null; state: string;
    amendedRent: { amountMinor: string; approvalRevision: string }; startOn: string; endOn: string };
  const scheduled = await test.step("review the exact signed version and record the future terms", async (): Promise<Receipt> => {
    await page.getByLabel("Record a different rent from the signed renewal").check();
    const amount = page.getByLabel("New signed rent (USD)");
    const termEnd = page.getByLabel("Renewed term ends");
    const usesReviewedTerms = page.getByLabel(/I reviewed the externally signed renewal/);
    const picker = page.getByLabel("Signed renewal PDF", { exact: true });
    const search = page.getByRole("searchbox", { name: "Search signed renewal pdf", exact: true });
    const searchOptions = page.getByRole("button", { name: "Search signed renewal pdf options", exact: true });
    const scheduleRenewal = page.getByRole("button", { name: "Schedule renewal", exact: true });
    const exactOption = picker.locator(`option[value="${renewal.versionId}"]`);
    await amount.fill("1375.00");
    await termEnd.fill(renewedEnd);
    await expect(picker.locator("option")).toHaveCount(26);
    await expect(exactOption).toHaveCount(0);
    await page.getByRole("button", { name: "Load more signed renewal pdf options", exact: true }).click();
    await expect(picker.locator("option")).toHaveCount(51);
    await expect(exactOption).toHaveCount(0);

    await picker.selectOption(stale.versionId);
    await usesReviewedTerms.check();
    await expect(scheduleRenewal).toBeEnabled();
    localSql(`insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,
      mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values(${org},${quote(stale.documentId)},2,'private-documents',${quote(`renewal-picker-fixtures/${stale.documentId}/replacement.pdf`)},
        'application/pdf',128,repeat('b',64),'replacement.pdf',${quote(owner)},'quarantined');`);
    await search.fill("A Renewal picker fixture");
    await searchOptions.click();
    await expect(page.getByRole("status").filter({ hasText: /^103 matching options\./ })).toBeVisible();
    await expect(picker).toHaveValue("");
    await expect(picker.locator(`option[value="${stale.versionId}"]`)).toHaveCount(0);
    await expect(usesReviewedTerms).not.toBeChecked();
    await expect(scheduleRenewal).toBeDisabled();
    await expect(amount).toHaveValue("1375.00");
    await expect(termEnd).toHaveValue(renewedEnd);

    await search.fill(renewalTitle);
    await searchOptions.click();
    await expect(exactOption).toHaveCount(1);
    await picker.selectOption(renewal.versionId);
    await expect(page.getByRole("link", { name: "Download selected renewal PDF" })).toHaveAttribute("href", download);
    const reviewed = await page.request.get(download);
    expect(reviewed.ok()).toBe(true);
    expect(createHash("sha256").update(await reviewed.body()).digest("hex")).toBe(renewal.hash);
    await usesReviewedTerms.check();
    await search.fill("A Renewal picker fixture");
    await searchOptions.click();
    await expect(page.getByRole("status").filter({ hasText: /^103 matching options\./ })).toBeVisible();
    await expect(picker).toHaveValue(renewal.versionId);
    await expect(usesReviewedTerms).toBeChecked();
    await expect(page.getByRole("link", { name: "Download selected renewal PDF" })).toHaveAttribute("href", download);
    const pending = capture();
    await scheduleRenewal.click();
    const response = await pending;
    expect(response.status(), await response.text()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({
      priorLeaseId: active.leaseId, documentVersionId: renewal.versionId, firstChargeOn: effectiveOn,
      amendedRent: { amountMinor: signedRent, expectedRevision: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    const receipt: Receipt = await response.json();
    expect(receipt).toMatchObject({ tenancyId: active.tenancyId, state: "scheduled", leaseId: null,
      startOn: effectiveOn, endOn: renewedEnd, amendedRent: { amountMinor: String(signedRent) } });
    await expect(page.getByRole("link", { name: "Download reviewed renewal PDF" })).toHaveAttribute("href", download);
    await expect(page.getByText(`Apply the recorded rent change on ${effectiveOn} in the property's local time.`)).toBeVisible();
    expect(await page.getByRole("button", { name: "Apply dated renewal" }).count()).toBe(0);
    expect({ charges: chargeRows(), oldTerms: oldTerms(), schedule: oldSchedule() }).toEqual(baseline);
    return receipt;
  });

  const scheduledReviewHref = `${path}#scheduled-renewal-${scheduled.renewalId}`;
  const liveBlockerCount = page.locator("dt").filter({ hasText: blockerLabel }).locator("..").locator("dd");
  const readClosureRenewal = () => read<{
    count: number;
    renewal: { id: string; tenancy_id: string; document_id: string; document_version_id: string; state: string };
    tenancyLeaseId: string;
    possessionEnd: string;
    closureActions: number;
    audits: number;
    events: number;
  }>(`begin read only; select jsonb_build_object(
    'count',(select count(*) from private.tenancy_renewals pending where pending.organization_id=r.organization_id and pending.state='scheduled'),
    'renewal',to_jsonb(r),'tenancyLeaseId',t.lease_id,'possessionEnd',t.possession_end,
    'closureActions',(select count(*) from private.organization_closure_actions c where c.organization_id=r.organization_id),
    'audits',(select count(*) from audit.audit_events a where a.organization_id=r.organization_id
      and a.resource_type='tenancy_renewal' and a.resource_id=r.id),
    'events',(select count(*) from private.outbox_events e where e.organization_id=r.organization_id
      and e.aggregate_type='tenancy_renewal' and e.aggregate_id=r.id)
    ) from private.tenancy_renewals r join public.tenancies t on t.organization_id=r.organization_id and t.id=r.tenancy_id
    where r.organization_id=${org} and r.tenancy_id=${tenancy} and r.id=${quote(scheduled.renewalId)}; commit;`);

  const beforeReview = await test.step("open the exact scheduled renewal from the closure blocker without changing it", async () => {
    const before = readClosureRenewal();
    expect(before).toMatchObject({ count: 1, tenancyLeaseId: active.leaseId, closureActions: 0, audits: 1, events: 1,
      renewal: { id: scheduled.renewalId, tenancy_id: active.tenancyId, document_id: renewal.documentId,
        document_version_id: renewal.versionId, state: "scheduled" } });

    const staffContext = await browser.newContext({ baseURL });
    try {
      const staffPage = await staffContext.newPage();
      await signIn(staffPage, staffEmail, password, blockerPath);
      await expect(staffPage.getByText("Workspace ownership required", { exact: true })).toBeVisible();
      await expect(staffPage.getByRole("link", { name: "Review scheduled renewal", exact: true })).toHaveCount(0);
      await expect(staffPage.getByText(/Synthetic renewal property|Renewal Suite/)).toHaveCount(0);
    } finally {
      await staffContext.close();
    }

    await page.goto(closurePath);
    await expect(liveBlockerCount).toHaveText("1");
    const occupiedTenancies = page.getByRole("link", { name: "Active or ending tenancies", exact: true });
    await expect(occupiedTenancies).toHaveAttribute("href", "/app/residents?view=current");
    await occupiedTenancies.click();
    await expect(page).toHaveURL("/app/residents?view=current");
    const occupiedTenancy = page.getByRole("link", { name: "Open tenancy for Synthetic Resident, unit Renewal Suite" });
    await expect(occupiedTenancy).toHaveAttribute("href", closeout);
    await page.goto(closurePath);

    const blocker = page.getByRole("link", { name: blockerLabel, exact: true });
    await expect(blocker).toHaveAttribute("href", blockerPath);
    await blocker.click();
    await expect(page).toHaveURL(blockerPath);
    await expect(page.getByRole("heading", { name: blockerLabel, exact: true })).toBeVisible();
    await expect(page.getByText("Showing 1 of 1 scheduled renewals", { exact: true })).toBeVisible();
    const exactRenewal = page.getByRole("link", { name: "Review scheduled renewal", exact: true });
    await expect(exactRenewal).toHaveCount(1);
    await expect(exactRenewal).toHaveAttribute("href", scheduledReviewHref);
    const row = page.getByRole("listitem").filter({ has: exactRenewal });
    await expect(row).toContainText("Synthetic renewal property");
    await expect(row).toContainText("Renewal Suite");
    await expect(row).toContainText(effectiveOn);
    await expect(row).toContainText(renewedEnd);
    await exactRenewal.click();
    await expect(page).toHaveURL(scheduledReviewHref);
    const card = page.locator(`#scheduled-renewal-${scheduled.renewalId}`);
    await expect(card.getByRole("heading", { name: "Scheduled renewal", exact: true })).toBeVisible();
    await expect(card.getByRole("link", { name: "Download reviewed renewal PDF", exact: true })).toHaveAttribute("href", download);
    const reviewed = await page.request.get(download);
    expect(reviewed.ok()).toBe(true);
    expect(createHash("sha256").update(await reviewed.body()).digest("hex")).toBe(renewal.hash);
    expect(readClosureRenewal()).toEqual(before);
    expect({ charges: chargeRows(), oldTerms: oldTerms(), schedule: oldSchedule() }).toEqual(baseline);
    return before;
  });

  const applied = await test.step("apply the same approval on its effective property date", async (): Promise<Receipt> => {
    // Advance only this disposable fixture's property-local date to the
    // signed start, using the same calendar boundary as the native finance proof.
    localSql(`update public.properties set time_zone=${quote(effectiveZone)} where organization_id=${org} and id=${property};`);
    await page.reload();
    await expect(page.getByText(/Signed rent \$1,375\.00/)).toBeVisible();
    const endpoint = (url: URL) => url.origin === baseURL && url.pathname === apiPath;
    let committed: { body: string; operationKey: string; receipt: Receipt } | undefined;
    const dropCommitted = async (route: Route) => {
      const browserRequest = route.request();
      if (committed || browserRequest.method() !== "POST") return route.fallback();
      try {
        const request = browserRequest.postDataJSON();
        expect(request).toMatchObject({
          action: "apply", renewalId: scheduled.renewalId, approvalRevision: scheduled.amendedRent.approvalRevision,
          operationKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
        });
        expect(browserRequest.headers()["x-crecy-expected-actor"]).toBe(owner);
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.status(), await response.text()).toBe(200);
        expect(response.headers()["x-crecy-renewal-operation-key"]).toBe(request.operationKey);
        committed = { body: browserRequest.postData()!, operationKey: request.operationKey, receipt: await response.json() };
      } finally {
        await route.abort("connectionreset");
      }
    };
    await page.route(endpoint, dropCommitted);
    const retry = page.getByRole("button", { name: "Retry same request", exact: true });
    try {
      await page.getByRole("button", { name: "Apply dated renewal" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "The result could not be confirmed." })).toBeVisible();
      await expect(retry).toBeFocused();
      await expect(page.getByText("Renewal effective.", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Cancel scheduled renewal" })).toBeDisabled();
    } finally {
      await page.unroute(endpoint, dropCommitted);
    }
    if (!committed) throw new Error("The renewal was not committed before the response was interrupted.");
    const operation = quote(committed.operationKey);
    const renewalRecord = quote(scheduled.renewalId);
    const effectCounts = () => read<{ receipts: number; audits: number; events: number }>(`begin read only;
      select jsonb_build_object(
        'receipts',(select count(*) from private.idempotency_records i where i.organization_id=${org}
          and i.actor_user_id=${quote(owner)} and i.route='TransitionTenancyRenewal' and i.idempotency_key=${operation}
          and i.resource_id=${renewalRecord} and i.response_body->>'state'='effective'),
        'audits',(select count(*) from audit.audit_events a where a.organization_id=${org}
          and a.resource_id=${renewalRecord} and a.correlation_id=${operation} and a.action_code='tenancy.renewal_effective'),
        'events',(select count(*) from private.outbox_events e where e.organization_id=${org}
          and e.aggregate_id=${renewalRecord} and e.correlation_id=${operation} and e.event_type='tenancy.renewal_effective'));
      commit;`);
    const counts = effectCounts();
    expect(counts).toEqual({ receipts: 1, audits: 1, events: 1 });
    expect(readClosureRenewal()).toMatchObject({ count: 0, tenancyLeaseId: committed.receipt.leaseId,
      renewal: { id: scheduled.renewalId, document_version_id: renewal.versionId, state: "effective" } });
    const readback = page.getByRole("link", { name: "Check recorded renewal (opens in a new tab)", exact: true });
    await expect(readback).toHaveAttribute("href", scheduledReviewHref);
    const [history] = await Promise.all([page.context().waitForEvent("page"), readback.click()]);
    try {
      await expect(history).toHaveURL(scheduledReviewHref);
      await expect(history.locator(`#scheduled-renewal-${scheduled.renewalId}`)).toContainText("effective");
      await expect(history.getByRole("link", { name: "Download reviewed renewal PDF" })).toHaveAttribute("href", download);
      expect(effectCounts()).toEqual(counts);
    } finally {
      await history.close();
    }

    const pending = capture();
    await retry.click();
    const response = await pending;
    expect(response.status(), await response.text()).toBe(200);
    expect(response.headers()["x-crecy-renewal-operation-key"]).toBe(committed.operationKey);
    expect(response.request().headers()["x-crecy-expected-actor"]).toBe(owner);
    expect(response.request().postData()).toBe(committed.body);
    const receipt: Receipt = await response.json();
    expect(receipt).toEqual(committed.receipt);
    expect(effectCounts()).toEqual(counts);
    await testInfo.attach("signed-renewal-apply-recovery", {
      contentType: "application/json",
      body: JSON.stringify({ tenancyId: active.tenancyId, renewalId: receipt.renewalId, leaseId: receipt.leaseId,
        operationKey: committed.operationKey, versionId: renewal.versionId, receiptState: receipt.state,
        ...counts, committedBeforeResponseLoss: true, identicalRequestAndReceipt: true, exactHistoryReadback: true }),
    });
    expect(receipt).toMatchObject({ state: "effective", tenancyId: active.tenancyId,
      renewalId: scheduled.renewalId, amendedRent: scheduled.amendedRent });
    expect(receipt.leaseId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByText("$1,375.00 · weekly", { exact: true })).toBeVisible();
    await expect(page.getByText("Renewal effective.", { exact: true })).toBeVisible();
    expect({ charges: chargeRows(), oldTerms: oldTerms(), schedule: oldSchedule() }).toEqual(baseline);
    await page.reload();
    await expect(page.getByText("Renewal history", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download reviewed renewal PDF" })).toHaveAttribute("href", download);
    const historical = await page.request.get(download);
    expect(historical.ok()).toBe(true);
    expect(createHash("sha256").update(await historical.body()).digest("hex")).toBe(renewal.hash);
    return receipt;
  });

  await test.step("confirm the applied renewal clears closure readiness and the old cursor recovers", async () => {
    const appliedSnapshot = readClosureRenewal();
    expect(appliedSnapshot).toMatchObject({ count: 0, tenancyLeaseId: applied.leaseId,
      closureActions: beforeReview.closureActions, audits: beforeReview.audits + 1, events: beforeReview.events + 1,
      renewal: { id: scheduled.renewalId, tenancy_id: active.tenancyId, document_id: renewal.documentId,
        document_version_id: renewal.versionId, state: "effective" } });
    await page.goto(closurePath);
    await expect(liveBlockerCount).toHaveText("0");
    await expect(page.getByRole("link", { name: blockerLabel, exact: true })).toHaveCount(0);
    await page.goto(`${blockerPath}?after=${scheduled.renewalId}`);
    await expect(page.getByText("This scheduled renewal page is unavailable", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Review scheduled renewal", exact: true })).toHaveCount(0);
    const firstPage = page.getByRole("link", { name: "First page", exact: true });
    await expect(firstPage).toHaveAttribute("href", blockerPath);
    await firstPage.click();
    await expect(page).toHaveURL(blockerPath);
    await expect(page.getByText("No scheduled renewals to review.", { exact: true })).toBeVisible();
    expect(readClosureRenewal()).toEqual(appliedSnapshot);
    expect({ charges: chargeRows(), oldTerms: oldTerms(), schedule: oldSchedule() }).toEqual(baseline);

    await testInfo.attach("scheduled-renewal-closure-review", {
      contentType: "application/json",
      body: JSON.stringify({ tenancyId: active.tenancyId, renewalId: scheduled.renewalId,
        versionId: renewal.versionId, pdfSha256: renewal.hash, reviewHref: scheduledReviewHref,
        counts: [beforeReview.count, appliedSnapshot.count], ownerMfaReturn: true,
        nonownerDenied: true, readOnlyReview: true, staleCursorRecovers: true }),
    });
  });

  await test.step("verify original-term arrears and the first new charge on the same receivable", async () => {
    const updated = read<{ scheduleId: string; amount: number; cadence: string; versionId: string; proofHash: string;
      priorLeaseId: string; householdId: string; receivable: string }>(`select jsonb_build_object(
        'scheduleId',s.id,'amount',s.amount_minor,'cadence',s.cadence,'versionId',l.signed_document_version_id,'proofHash',dv.sha256_hex,
        'priorLeaseId',l.supersedes_lease_id,'householdId',l.household_id,'receivable',s.receivable_account_id
      ) from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      join public.charge_schedules s on s.organization_id=t.organization_id and s.tenancy_id=t.id and s.starts_on=${quote(effectiveOn)}
      join public.document_versions dv on dv.organization_id=l.organization_id and dv.id=l.signed_document_version_id
      where t.organization_id=${org} and t.id=${tenancy} and l.id=${quote(applied.leaseId)};`);
    expect(updated).toMatchObject({ amount: signedRent, cadence: "weekly", versionId: renewal.versionId, proofHash: renewal.hash,
      priorLeaseId: active.leaseId, householdId: active.householdId, receivable: active.receivableAccountId });
    expect(generate(effectiveOn, [active.chargeScheduleId, updated.scheduleId]).generatedCount).toBe(2);
    const charges = chargeRows();
    expect(charges[0]).toEqual(baseline.charges[0]);
    expect(charges.map((charge) => [charge.due_date, charge.amount_minor, charge.receivable_account_id, charge.status])).toEqual([
      [startsOn, originalRent, active.receivableAccountId, "open"], [oldCatchUp, originalRent, active.receivableAccountId, "open"],
      [effectiveOn, signedRent, active.receivableAccountId, "open"],
    ]);
    await page.goto(closeout);
    await expect(page.getByText("$3,875.00 owed", { exact: true })).toBeVisible();
    const readback = read<Record<string, string | number>>(`select jsonb_build_object(
      'originalLeaseStatus',(select status from public.leases where organization_id=${org} and id=${quote(active.leaseId)}),
      'payments',(select count(*) from public.payments where organization_id=${org}),
      'attempts',(select count(*) from public.payment_attempts where organization_id=${org}),
      'imbalanced',(select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
        group by journal_transaction_id having sum(debit_minor)<>sum(credit_minor)) as j),
      'scheduledEvents',(select count(*) from private.outbox_events where organization_id=${org} and event_type='tenancy.renewal_scheduled'),
      'effectiveEvents',(select count(*) from private.outbox_events where organization_id=${org} and event_type='tenancy.renewal_effective')
    );`);
    expect(readback).toEqual({ originalLeaseStatus: "superseded", payments: 0, attempts: 0, imbalanced: 0, scheduledEvents: 1, effectiveEvents: 1 });
    const evidence = testInfo.outputPath("signed-rent-renewal-evidence.json");
    await writeFile(evidence, JSON.stringify({ postgres, beforeDay, effectiveOn, priorRentMinor: originalRent,
      futureRentMinor: signedRent, openChargeMinor: charges.map((charge) => charge.amount_minor),
      renewalPdfPicker: { initiallyEligible: backlogCount + 1, loadedBeforeSearch: 50, staleVersionId: stale.versionId,
        staleReviewCleared: true, draftTermsPreserved: true, exactSelectedVersionId: renewal.versionId, selectionSurvivedFilter: true },
      exactPdfReviewed: true, originalReceivableRetained: true, chargesCheckedByBrowser: true, ...readback }, null, 2) + "\n");
    await testInfo.attach("native signed renewal evidence", { path: evidence, contentType: "application/json" });
  });
});
