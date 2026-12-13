import { expect, test, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { ExistingLeaseActivationReceipt } from "../src/lib/validation/leasing";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const database = process.env.CRECY_STANDALONE_AGREEMENT_PICKER_E2E_DB_URL!;
const operatorPath = "/app/agreements";
const optionsPath = "/api/v1/rental-agreements/issue-options";
const leaseOptionsPath = "/api/v1/tenancies/existing-lease-options";
const activationPath = "/api/v1/tenancies/activate-existing-lease";
const consentVersion = "esign_consent@1.0.0#260463bcf84a7827";
const q = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function nativeSql<T>(statement: string): T {
  const source = new URL(api);
  const db = new URL(database);
  if (source.hostname !== "127.0.0.1" || source.protocol !== "http:" || source.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN
    || db.hostname !== "127.0.0.1" || db.protocol !== "postgresql:" || db.pathname !== "/postgres") {
    throw new Error("Agreement picker qualification requires the selected disposable loopback stack.");
  }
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

async function expectPage(select: Locator, ids: string[]) {
  const options = select.locator('option:not([value=""])');
  await expect(options).toHaveCount(ids.length);
  expect(await options.evaluateAll((entries) => entries.map((entry) => (entry as HTMLOptionElement).value))).toEqual(ids);
}

function sourcePath(propertyId: string, unitId: string, versionId: string) {
  return operatorPath + "?" + new URLSearchParams({ propertyId, unitId, versionId });
}

async function issueSubmission(request: Request) {
  const headers = request.headers();
  const action = headers["next-action"];
  const contentType = headers["content-type"];
  const body = request.postDataBuffer();
  if (!action || !contentType || !body) throw new Error("The signing action was missing its request body.");

  if (!contentType.startsWith("multipart/form-data;")) return { action, contentType, bodySha256: hash(body) };
  // Fetch chooses a new MIME boundary for each submission. Compare every
  // decoded React FormData field, including its order and argument markers.
  const form = await new Response(new Uint8Array(body), { headers: { "content-type": contentType } }).formData();
  const fields = Array.from(form.entries(), ([name, value]) => {
    if (typeof value !== "string") throw new Error("The signing action unexpectedly contained a file.");
    return [name, value];
  });
  return { action, fields };
}

async function expectPrivatePdf(page: Page, path: string, digest: string) {
  const signed = await page.request.get(path, { maxRedirects: 0 });
  expect(signed.status()).toBe(303);
  const download = new URL(signed.headers().location!);
  expect(download.origin).toBe(new URL(api).origin);
  const payload = await page.request.get(download.href, { maxRedirects: 0 });
  expect(payload.status()).toBe(200);
  expect(hash(await payload.body())).toBe(digest);
}

test("a verified owner pages standalone agreement sources and only a named verified renter signs the exact PDF", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3261");
  expect(nativeSql<string>("select to_json(current_setting('server_version'));")).toMatch(/^17\./);
  const service = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const password = "local-agreement-" + randomUUID();
  async function identity(role: string, confirmed = true) {
    const email = "agreement-" + role + "-" + nonce + "@example.invalid";
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: confirmed });
    if (error || !data.user || Boolean(data.user.email_confirmed_at) !== confirmed) {
      throw new Error("Could not create the expected disposable Auth identity.");
    }
    return { id: data.user.id, email };
  }
  const [owner, staff, renter, unconfirmed, outside] = await Promise.all([
    identity("owner"), identity("staff"), identity("renter"), identity("unconfirmed", false), identity("outside"),
  ]);
  const { organizationId } = nativeSql<{ organizationId: string }>(`set role service_role; select public.create_organization_as_actor(
    ${q(owner.id)},'Synthetic agreement portfolio',${q("agreement-" + nonce)},'property_manager','US','en-US','UTC',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${q(randomUUID())});`);
  const org = q(organizationId);
  const [entity, book, membership, outsideMembership] = Array.from({ length: 4 }, () => q(randomUUID()));
  const property = { id: randomUUID(), name: "ZZ Agreement property" };
  const rental = { id: randomUUID(), name: "ZZ-Agreement rental" };
  const properties = [...choices("A Property "), property];
  const rentals = [...choices("A-"), rental];
  const files = choices("A Agreement ").map((row) => ({ ...row, versionId: randomUUID() }));
  const existingLeases = choices("A Existing lease ").map((row) => ({ ...row, versionId: randomUUID() }));
  const selected = { id: randomUUID(), versionId: randomUUID(), name: "ZZ Whole property agreement" };
  const neighbor = { id: randomUUID(), versionId: randomUUID(), name: "Neighbor rental agreement" };
  const filename = "whole-property-agreement.pdf";
  const storagePath = `organizations/${organizationId}/property/${property.id}/${selected.versionId}/${filename}`;
  const pdf = syntheticPdf("Exact whole property agreement " + nonce);
  const digest = hash(pdf);
  const upload = await service.storage.from("private-documents").upload(storagePath, pdf, { contentType: "application/pdf" });
  expect(upload.error).toBeNull();

  nativeSql(`begin;
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,created_by)
      values(${entity},${org},'Synthetic agreement entity','Synthetic agreement entity','US','company',${q(owner.id)});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${book},${org},${entity},'Agreement book','USD');
    insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      name,property_type,country_code,address_line1,time_zone,status)
      select ids.id,${org},${entity},${book},(select id from public.country_profiles where code='US_NATIONAL'),
        ids.name,'multifamily','US','31 Fixture Lane','UTC','active'
      from (values ${properties.map((row) => `(${q(row.id)}::uuid,${q(row.name)})`).join(",")}) ids(id,name);
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values(${membership},${org},${q(staff.id)},'property_manager','active'),
        (${outsideMembership},${org},${q(outside.id)},'property_manager','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values(${org},${membership},${q(property.id)}),(${org},${outsideMembership},${q(properties[0].id)});
    insert into public.units(id,organization_id,property_id,unit_code)
      values ${rentals.map((row) => `(${q(row.id)},${org},${q(property.id)},${q(row.name)})`).join(",")};
    insert into public.documents(id,organization_id,property_id,unit_id,document_type,title)
      values ${[...files, selected, neighbor, ...existingLeases].map((row) => {
        const unitId = row === selected ? "null" : q(row === neighbor ? rentals[0].id : rental.id);
        const type = existingLeases.includes(row) ? "signed_lease" : "rental_agreement_source";
        return `(${q(row.id)},${org},${q(property.id)},${unitId},${q(type)},${q(row.name)})`;
      }).join(",")};
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status)
      values ${[...files, selected, neighbor, ...existingLeases].map((row) => `(${q(row.versionId)},${org},${q(row.id)},1,'private-documents',
        ${q(row === selected ? storagePath : "fixture/" + row.versionId + ".pdf")},'application/pdf',${pdf.length},${q(digest)},
        ${q(row === selected ? filename : "fixture.pdf")},'clean')`).join(",")};
    commit;`);
  const effects = () => nativeSql<Record<string, number>>(`begin read only;
    select jsonb_build_object('leases',(select count(*) from public.leases where organization_id=${org}),
      'tenancies',(select count(*) from public.tenancies where organization_id=${org}),
      'chargeSchedules',(select count(*) from public.charge_schedules where organization_id=${org}),
      'charges',(select count(*) from public.charges where organization_id=${org}),
      'journals',(select count(*) from public.journal_transactions where organization_id=${org}),
      'rentalClaims',(select count(*) from private.rental_agreement_signer_claims c
        join private.rental_agreements a on a.id=c.agreement_id where a.organization_id=${org}),
      'stripeConnections',(select count(*) from public.provider_connections),
      'paymentWebhooks',(select count(*) from private.provider_webhook_events),
      'billingWebhooks',(select count(*) from private.platform_billing_events),
      'mailEvents',(select count(*) from private.resend_notification_events),
      'notificationDeliveries',(select count(*) from private.notification_deliveries));
    commit;`);
  const envelopeCount = () => nativeSql<number>(`select to_json(count(*)) from private.rental_agreements where organization_id=${org};`);
  const before = effects();
  expect(before).toMatchObject({ leases: 0, tenancies: 0, chargeSchedules: 0, charges: 0, journals: 0, rentalClaims: 0 });
  expect(envelopeCount()).toBe(0);

  const allowed = new Set([baseURL, new URL(api).origin]);
  const blockedElsewhere = async (target: Page) => {
    await target.route("**/*", (route) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await target.setViewportSize({ width: 390, height: 844 });
  };
  const staffContext = await browser.newContext({ baseURL });
  const renterContext = await browser.newContext({ baseURL });
  const outsideContext = await browser.newContext({ baseURL });
  try {
    const staffPage = await staffContext.newPage();
    const renterPage = await renterContext.newPage();
    const outsidePage = await outsideContext.newPage();
    await Promise.all([page, staffPage, renterPage, outsidePage].map(blockedElsewhere));
    const pdfSelect = page.getByLabel("Agreement PDF version", { exact: true });
    const issue = page.getByRole("button", { name: "Create signing request", exact: true });
    const ownerCheck = page.getByRole("link", { name: "Verify with MFA to issue an agreement" });
    const propertyOptions = { data: { organizationId, kind: "properties" } };
    await test.step("require current owner authority and a real MFA verification", async () => {
      await signIn(page, owner.email, password, operatorPath);
      await expect(ownerCheck).toBeVisible();
      await expect(issue).toHaveCount(0);
      await expect(pdfSelect).toHaveCount(0);
      const lowAssurance = await page.request.post(optionsPath, propertyOptions);
      expect(lowAssurance.status()).toBe(403);
      expect(await lowAssurance.json()).toMatchObject({ mode: "mfaRequired" });
      await ownerCheck.click();
      await enrollLocalAuthenticator(page);
      await expect(page).toHaveURL(operatorPath + "?view=open");
      await expect(ownerCheck).toHaveCount(0);
      await page.goto(operatorPath);

      await signIn(staffPage, staff.email, password, operatorPath);
      await staffPage.goto("/settings/security/mfa?returnTo=" + encodeURIComponent(operatorPath));
      await enrollLocalAuthenticator(staffPage);
      await expect(staffPage).toHaveURL(operatorPath);
      await staffPage.goto(sourcePath(property.id, rental.id, selected.versionId));
      await expect(staffPage.getByLabel("Agreement PDF version", { exact: true })).toHaveCount(0);
      await expect(staffPage.getByRole("button", { name: "Create signing request", exact: true })).toHaveCount(0);
      await expect(staffPage.getByRole("link", { name: "Download selected PDF", exact: true })).toHaveCount(0);
      const forbidden = await staffPage.request.post(optionsPath, propertyOptions);
      expect(forbidden.status()).toBe(403);
      expect(await forbidden.json()).toMatchObject({ mode: "forbidden" });
    });

    const selectedDownload = page.getByRole("link", { name: "Download selected PDF", exact: true });
    const selectedUrl = sourcePath(property.id, rental.id, selected.versionId);
    const exactDownload = `/api/v1/documents/${selected.id}/download?versionId=${selected.versionId}`;
    await test.step("page 29 options in each control and pin the exact whole-property PDF", async () => {
      const propertySelect = page.getByLabel("Property", { exact: true });
      const rentalSelect = page.getByLabel("Rental", { exact: true });
      const stages = [
        { kind: "properties", label: "property", control: propertySelect, ids: properties.map((row) => row.id), target: property.id },
        { kind: "units", label: "rental", control: rentalSelect, ids: rentals.map((row) => row.id), target: rental.id },
        { kind: "documents", label: "agreement pdf version", control: pdfSelect, ids: [...files, selected].map((row) => row.versionId), target: selected.versionId },
      ];
      for (const stage of stages) {
        await expectPage(stage.control, stage.ids.slice(0, 25));
        const next = page.waitForResponse((response) => {
          const request = response.request();
          return new URL(request.url()).pathname === optionsPath && request.method() === "POST"
            && request.postDataJSON().kind === stage.kind;
        });
        await page.getByRole("button", { name: `Load more ${stage.label} options`, exact: true }).click();
        const response = await next;
        expect(response.status()).toBe(200);
        expect(response.request().postDataJSON()).toMatchObject({ afterId: stage.ids[24] });
        const body = await response.json() as { total: number; items: { id: string }[]; nextId: string | null };
        expect(body).toMatchObject({ total: 29, nextId: null });
        expect(body.items.map((item) => item.id)).toEqual(stage.ids.slice(25));
        await expectPage(stage.control, stage.ids);
        await stage.control.selectOption(stage.target);
        await expect(stage.control).toHaveValue(stage.target);
      }
      await expect(page).toHaveURL(selectedUrl);
      await expect(selectedDownload).toHaveAttribute("href", exactDownload);
      await expectPrivatePdf(page, exactDownload, digest);

      await page.goto(sourcePath(property.id, rental.id, neighbor.versionId));
      await expect(page.getByText("The requested agreement PDF version is unavailable. Choose the current scanned version.")).toBeVisible();
      await expect(pdfSelect).toHaveValue("");
      await expect(selectedDownload).toHaveCount(0);
      await page.goto(selectedUrl);
      await expect(pdfSelect).toHaveValue(selected.versionId);
      await expect(selectedDownload).toHaveAttribute("href", exactDownload);
    });

    let agreementId = "";
    await test.step("reject an unconfirmed recipient and recover the named renter's committed signing request", async () => {
      const emails = page.getByLabel("Renter email addresses", { exact: true });
      const days = page.getByLabel("Days to sign", { exact: true });
      const authority = page.getByLabel("I have authority to sign for this rental, and this PDF is for the renters listed above.", { exact: true });
      await emails.fill(unconfirmed.email);
      await days.fill("7");
      await authority.check();
      await issue.click();
      await expect(page.getByText("Each renter needs a separate verified Crecy account. Check the addresses with the renters before trying again.")).toBeVisible();
      expect(envelopeCount()).toBe(0);
      expect(effects()).toEqual(before);

      await emails.fill(renter.email);
      await days.fill("7");
      await authority.check();
      agreementId = await page.locator('input[name="agreementId"]').inputValue();
      expect(agreementId).toMatch(/^[a-f0-9-]{36}$/);
      const agreementPath = `${operatorPath}/${agreementId}`;
      await expect(page).toHaveURL(selectedUrl);
      const selectedActionUrl = new URL(selectedUrl, baseURL).href;
      const isIssue = (request: Request) => request.url() === selectedActionUrl
        && request.method() === "POST" && Boolean(request.headers()["next-action"]);
      const readEnvelopes = () => nativeSql<Array<{
        envelope: Record<string, unknown>; signers: { user_id: string; capacity: string }[];
        signatures: number; issueAudits: number; issueEvents: number;
      }>>(`begin read only;
        select coalesce(jsonb_agg(jsonb_build_object('envelope',to_jsonb(a),
          'signers',(select jsonb_agg(to_jsonb(s) order by s.capacity,s.user_id)
            from private.rental_agreement_signers s where s.agreement_id=a.id),
          'signatures',(select count(*) from private.rental_agreement_signatures s where s.agreement_id=a.id),
          'issueAudits',(select count(*) from audit.audit_events e where e.organization_id=${org}
            and e.resource_id=a.id and e.action_code='rental_agreement.issued'),
          'issueEvents',(select count(*) from private.outbox_events e where e.organization_id=${org}
            and e.aggregate_id=a.id and e.event_type='rental_agreement.issued')
        ) order by a.id),'[]'::jsonb) from private.rental_agreements a where a.organization_id=${org};
        commit;`);
      let intercepted = false;
      let submitted: Awaited<ReturnType<typeof issueSubmission>> | undefined;
      let committed: ReturnType<typeof readEnvelopes> | undefined;
      const loseFirstResponse = async (route: Route) => {
        if (intercepted || !isIssue(route.request())) return route.fallback();
        intercepted = true;
        try {
          submitted = await issueSubmission(route.request());
          const response = await route.fetch({ maxRedirects: 0 });
          expect(response.status()).toBe(200);
          committed = readEnvelopes();
          expect(committed).toHaveLength(1);
          expect(committed).toMatchObject([{
            envelope: { id: agreementId, property_id: property.id, unit_id: rental.id, source_version_id: selected.versionId,
              source_sha256: digest, created_by: owner.id, status: "open" },
            signers: [{ user_id: owner.id, capacity: "landlord" }, { user_id: renter.id, capacity: "lessee" }],
            signatures: 0, issueAudits: 1, issueEvents: 1,
          }]);
        } finally {
          await route.abort("connectionreset");
        }
      };
      await page.route(selectedActionUrl, loseFirstResponse);
      try {
        await issue.click();
        await expect(page.getByRole("alert").filter({ hasText: "The signing request could not be confirmed." })).toBeVisible();
        await expect(page.getByRole("link", { name: "Check signing request", exact: true })).toHaveAttribute("href", agreementPath);
        await expect(emails).toHaveValue(renter.email);
        await expect(pdfSelect).toHaveValue(selected.versionId);
        const controls = [page.getByLabel("Property", { exact: true }), page.getByLabel("Rental", { exact: true }),
          emails, days, authority, pdfSelect, issue];
        await Promise.all(controls.map((control) => expect(control).toBeDisabled()));
      } finally {
        await page.unroute(selectedActionUrl, loseFirstResponse);
      }

      if (!submitted || !committed) throw new Error("The initial signing request did not commit before its response was lost.");
      const replayResponse = page.waitForResponse((response) => isIssue(response.request()));
      await page.getByRole("button", { name: "Retry same signing request", exact: true }).click();
      const replay = await replayResponse;
      expect(replay.status()).toBe(200);
      expect(await issueSubmission(replay.request())).toEqual(submitted);
      await expect(page).toHaveURL(agreementPath);
      expect(envelopeCount()).toBe(1);
      expect(readEnvelopes()).toEqual(committed);
      expect(effects()).toEqual(before);
      await testInfo.attach("standalone-agreement-issue-recovery-readback", {
        contentType: "application/json",
        body: JSON.stringify({ organizationId, agreementId, issueAudits: 1, issueEvents: 1, envelopeCount: 1,
          originalEnvelopeSha256: hash(Buffer.from(JSON.stringify(committed))), identicalActionSubmission: true }, null, 2),
      });
      await expect(page.getByRole("heading", { name: "Link for renters" })).toBeVisible();
      await expect(page.getByText("0 of 2 signed", { exact: false })).toBeVisible();
    });

    await test.step("only the named renter reads the issued bytes and records published consent", async () => {
      const participant = `/documents/agreements/${agreementId}`;
      const source = `/api/v1/rental-agreements/${agreementId}/artifacts?surface=participant&kind=source`;
      await staffPage.goto(participant);
      await expect(staffPage.getByText("This agreement is unavailable to your account.")).toBeVisible();
      expect((await staffPage.request.get(source, { maxRedirects: 0 })).status()).toBe(404);
      await signIn(renterPage, renter.email, password, participant);
      await expect(renterPage.getByRole("link", { name: "Download agreement PDF", exact: true })).toHaveAttribute("href", source);
      await expectPrivatePdf(renterPage, source, digest);
      await renterPage.getByLabel("Full legal name").fill("Synthetic Named Renter");
      await renterPage.getByLabel("I have read this version of the agreement PDF.").check();
      await renterPage.getByLabel(/I consent to the use of electronic records/).check();
      await renterPage.getByLabel(/I intend my electronic signature to bind me/).check();
      await renterPage.getByRole("button", { name: "Sign agreement" }).click();
      await expect(renterPage.getByText("1 of 2 signed", { exact: false })).toBeVisible();
    });

    const id = q(agreementId);
    const receipt = nativeSql(`begin read only;
      select jsonb_build_object('agreementId',a.id,'propertyId',a.property_id,'rentalId',a.unit_id,
        'sourceVersionId',a.source_version_id,'sha256',a.source_sha256,'issuer',a.created_by,'status',a.status,
        'durationDays',extract(epoch from (a.expires_at-a.issued_at))/86400,
        'signers',(select jsonb_agg(jsonb_build_object('id',s.user_id,'capacity',s.capacity) order by s.capacity)
          from private.rental_agreement_signers s where s.agreement_id=a.id),
        'signatures',(select jsonb_agg(jsonb_build_object('id',s.user_id,'consentVersion',s.consent_version,'name',s.signed_name))
          from private.rental_agreement_signatures s where s.agreement_id=a.id),
        'issueAudit',(select jsonb_build_object('actor',e.actor_user_id,'after',e.after_data) from audit.audit_events e
          where e.organization_id=${org} and e.resource_id=${id} and e.action_code='rental_agreement.issued'),
        'signatureAudits',(select count(*) from audit.audit_events e where e.organization_id=${org} and e.resource_id=${id}
          and e.action_code='rental_agreement.signed' and e.actor_user_id=${q(renter.id)}))
      from private.rental_agreements a where a.id=${id} and a.organization_id=${org};
      commit;`);
    expect(envelopeCount()).toBe(1);
    expect(receipt).toMatchObject({
      agreementId, propertyId: property.id, rentalId: rental.id, sourceVersionId: selected.versionId,
      sha256: digest, issuer: owner.id, status: "open", durationDays: 7, signatureAudits: 1,
      signers: [{ id: owner.id, capacity: "landlord" }, { id: renter.id, capacity: "lessee" }],
      signatures: [{ id: renter.id, consentVersion, name: "Synthetic Named Renter" }],
      issueAudit: { actor: owner.id, after: { sourceVersionId: selected.versionId,
        unitId: rental.id, requiredCount: 2, landlordAuthorityConfirmed: true } },
    });
    const after = effects();
    expect(after).toEqual(before);
    await testInfo.attach("standalone-agreement-picker-native-readback", {
      contentType: "application/json",
      body: JSON.stringify({ organizationId, receipt, propertyLevelSource: true, pageSizes: [25, 4],
        ownerMfaRequired: true, staffDenied: true, neighborVersionDenied: true, unconfirmedRecipientRejected: true,
        participantSourceMatches: true, before, after }, null, 2),
    });

    const { filed, readFiling } = await test.step("file the executed agreement and review its exact off-page PDF in tenancy setup", async () => {
      const agreementPath = `${operatorPath}/${agreementId}`;
      const operatorSource = `/api/v1/rental-agreements/${agreementId}/artifacts?surface=operator&kind=source`;
      await page.goto(agreementPath);
      await expect(page.getByText("1 of 2 signed", { exact: false })).toBeVisible();
      await expect(page.getByRole("link", { name: "Download agreement PDF", exact: true })).toHaveAttribute("href", operatorSource);
      await expectPrivatePdf(page, operatorSource, digest);
      await page.getByLabel("Full legal name", { exact: true }).fill("Synthetic Accountable Owner");
      await page.getByLabel("I have read this version of the agreement PDF.").check();
      await page.getByLabel(/I consent to the use of electronic records/).check();
      await page.getByLabel(/I intend my electronic signature to bind me/).check();
      await page.getByRole("button", { name: "Sign agreement", exact: true }).click();
      await expect(page.getByText("2 of 2 signed", { exact: false })).toBeVisible();
      const continueToSetup = page.getByRole("link", { name: "Continue to tenancy setup", exact: true });
      await expect(continueToSetup).toHaveCount(0);
      await page.getByRole("checkbox", { name: /File this exact PDF and signature record for this rental/ }).check();
      await page.getByRole("button", { name: "File for tenancy setup", exact: true }).click();
      const setupPath = "/app/leases/record?" + new URLSearchParams({ propertyId: property.id, unitId: rental.id, versionId: selected.versionId });
      await expect(continueToSetup).toHaveAttribute("href", setupPath);

      const readFiling = () => nativeSql<{ executionSha256: string; filing: Record<string, unknown> } & Record<string, unknown>>(`begin read only;
        select jsonb_build_object('agreementId',a.id,'status',a.status,'sourceVersionId',a.source_version_id,
          'sourceSha256',a.source_sha256,'executionSha256',a.evidence_sha256,
          'signatures',(select jsonb_agg(jsonb_build_object('actorId',s.user_id,'capacity',s.capacity,'name',sig.signed_name,
            'consentVersion',sig.consent_version) order by s.capacity) from private.rental_agreement_signers s
            join private.rental_agreement_signatures sig on sig.agreement_id=s.agreement_id and sig.user_id=s.user_id
            where s.agreement_id=a.id),
          'filing',jsonb_build_object('documentId',f.document_id,'filedBy',f.filed_by,'tenancyId',f.tenancy_id,
            'unitId',d.unit_id,'documentType',d.document_type,'versionId',dv.id,'sha256',dv.sha256_hex,'uploadStatus',dv.upload_status),
          'executionAudits',(select count(*) from audit.audit_events e where e.organization_id=a.organization_id and e.resource_id=a.id
            and e.action_code='rental_agreement.executed'),
          'filingAudits',(select count(*) from audit.audit_events e where e.organization_id=a.organization_id and e.resource_id=a.id
            and e.action_code='rental_agreement.filed'),
          'filingEvents',(select count(*) from private.outbox_events e where e.organization_id=a.organization_id and e.aggregate_id=a.id
            and e.event_type='rental_agreement.filed'))
        from private.rental_agreements a join private.rental_agreement_filings f on f.organization_id=a.organization_id and f.agreement_id=a.id
        join public.documents d on d.organization_id=f.organization_id and d.id=f.document_id
        join public.document_versions dv on dv.organization_id=d.organization_id and dv.document_id=d.id and dv.id=a.source_version_id
        where a.organization_id=${org} and a.id=${id}; commit;`);
      const filed = readFiling();
      expect(filed).toMatchObject({ agreementId, status: "executed", sourceVersionId: selected.versionId, sourceSha256: digest,
        executionSha256: expect.stringMatching(/^[0-9a-f]{64}$/), executionAudits: 1, filingAudits: 1, filingEvents: 1,
        signatures: [{ actorId: owner.id, capacity: "landlord", name: "Synthetic Accountable Owner", consentVersion },
          { actorId: renter.id, capacity: "lessee", name: "Synthetic Named Renter", consentVersion }],
        filing: { documentId: selected.id, filedBy: owner.id, tenancyId: null, unitId: rental.id, documentType: "lease",
          versionId: selected.versionId, sha256: digest, uploadStatus: "clean" } });

      const pickerScope = { organizationId, kind: "documents", propertyId: property.id, unitId: rental.id };
      const firstPage = await page.request.post(leaseOptionsPath, { data: pickerScope });
      expect(firstPage.status()).toBe(200);
      const first = await firstPage.json() as { items: { versionId: string }[]; total: number; nextId: string | null; selected: unknown };
      expect(first).toMatchObject({ total: 29, nextId: expect.any(String), selected: null });
      expect(first.items.map((item) => item.versionId)).toEqual(existingLeases.slice(0, 25).map((item) => item.versionId));
      await continueToSetup.click();
      await expect(page).toHaveURL(setupPath);
      await expect(page.getByLabel("Property", { exact: true })).toHaveValue(property.id);
      await expect(page.getByLabel("Unit", { exact: true })).toHaveValue(rental.id);
      await expect(page.getByLabel("Scanned signed lease version", { exact: true })).toHaveValue(selected.versionId);
      await expect(selectedDownload).toHaveAttribute("href", exactDownload);
      await expectPrivatePdf(page, exactDownload, digest);

      const participantBundle = `/api/v1/rental-agreements/${agreementId}/artifacts?surface=participant&kind=bundle`;
      expect((await staffPage.request.get(participantBundle, { maxRedirects: 0 })).status()).toBe(404);
      expect((await renterPage.request.post(leaseOptionsPath, { data: { ...pickerScope, selectedId: selected.versionId } })).status()).toBe(409);
      expect((await renterPage.request.get(exactDownload, { maxRedirects: 0 })).status()).toBe(404);
      expect(readFiling()).toEqual(filed);
      const finalEffects = effects();
      expect(finalEffects).toEqual(before);
      await testInfo.attach("standalone-filed-agreement-lease-selection", { contentType: "application/json", body: JSON.stringify({
        agreementId, filed, firstPageSize: first.items.length, exactVersionWasOffPage: true, selectedVersionId: selected.versionId,
        privatePdfSha256: digest, unrelatedParticipantDenied: true, renterOperatorSelectionDenied: true,
        effects: finalEffects,
      }, null, 2) });
      return { filed, readFiling };
    }, { timeout: 45_000 });

    await test.step("schedule only the verified renter from the exact filed agreement", async () => {
      const futureDate = nativeSql<string>("select to_json(((now() at time zone 'UTC')::date+2)::text);");
      const participantArtifact = `/api/v1/rental-agreements/${agreementId}/artifacts?surface=participant&kind=`;
      async function evidenceDigest() {
        const response = await renterPage.request.get(participantArtifact + "evidence", { maxRedirects: 0 });
        expect(response.status()).toBe(200);
        expect(response.headers()["x-evidence-sha256"]).toBe(filed.executionSha256);
        return hash(await response.body());
      }
      expect(await evidenceDigest()).toBe(filed.executionSha256);
      const householdName = "Synthetic verified agreement household";
      const renterName = { firstName: "Synthetic", lastName: "Named Renter" };
      const email = page.getByLabel("Email", { exact: true });
      await page.getByLabel("Household display name", { exact: true }).fill(householdName);
      await page.getByLabel("First name", { exact: true }).fill(renterName.firstName);
      await page.getByLabel("Last name", { exact: true }).fill(renterName.lastName);
      await page.getByLabel("Primary contact", { exact: true }).check();
      await page.getByLabel("Financially responsible", { exact: true }).check();
      await page.getByLabel("Start date", { exact: true }).fill(futureDate);
      await page.getByLabel("First recurring charge date", { exact: true }).fill(futureDate);
      await page.locator("#rent-amount").fill("1000.00");
      async function activate() {
        await page.getByRole("button", { name: "Review tenancy", exact: true }).click();
        await expect(page.getByText("Final review", { exact: true })).toBeVisible();
        await expect(page.locator("dd").and(page.getByText(`${selected.name} · v1 · ${filename}`, { exact: true }))).toBeVisible();
        const pending = page.waitForResponse((response) => new URL(response.url()).pathname === activationPath
          && response.request().method() === "POST");
        await page.getByRole("button", { name: "Confirm and activate tenancy", exact: true }).click();
        return pending;
      }
      const readHouseholdCount = () => nativeSql<number>(`select to_json(count(*)) from public.households where organization_id=${org};`);
      await email.fill(staff.email);
      const mismatch = await activate();
      expect(mismatch.status()).toBe(409);
      const rejection = "Responsible renters must match the verified email addresses that signed the filed agreement.";
      expect(await mismatch.json()).toMatchObject({ error: rejection });
      await expect(page.getByRole("alert").filter({ hasText: rejection })).toBeVisible();
      expect(readFiling()).toEqual(filed);
      expect(effects()).toEqual(before);
      expect(readHouseholdCount()).toBe(0);

      const submitted = mismatch.request().postDataJSON();
      expect(submitted.household.members).toEqual([{ ...renterName, email: staff.email, primaryContact: true, financiallyResponsible: true }]);
      await signIn(outsidePage, outside.email, password, "/app/leases/record");
      const denied = await outsidePage.request.post(activationPath, { headers: { "idempotency-key": randomUUID() }, data: {
        ...submitted, expectedActorId: outside.id,
        household: { displayName: householdName, members: [{ ...submitted.household.members[0], email: renter.email }] },
      } });
      expect(denied.status()).toBe(403);
      expect(await denied.json()).toMatchObject({ error: "You do not have permission for this property or opening balance." });
      expect(readFiling()).toEqual(filed);
      expect(effects()).toEqual(before);
      expect(readHouseholdCount()).toBe(0);

      await email.fill(renter.email);
      const activated = await activate();
      expect(activated.status(), await activated.text()).toBe(201);
      const activation = await activated.json() as ExistingLeaseActivationReceipt;
      expect(activation).toMatchObject({ possessionStatus: "scheduled", signedDocumentVersionId: selected.versionId });
      expect(activated.request().postDataJSON()).toEqual({
        organizationId, expectedActorId: owner.id, propertyId: property.id, unitId: rental.id,
        household: { displayName: householdName, members: [{ ...renterName, email: renter.email, primaryContact: true, financiallyResponsible: true }] },
        lease: { source: "operator_supplied", startDate: futureDate, rentAmountMinor: 100000, currencyCode: "USD", rentFrequency: "monthly",
          signedDocumentId: selected.id, signedDocumentVersionId: selected.versionId },
        openingBalanceMinor: 0, firstChargeDueDate: futureDate,
      });
      const activationKey = activated.request().headers()["idempotency-key"];
      expect(activationKey).toMatch(/^[0-9a-f-]{36}$/);
      expect(activationKey).not.toBe(mismatch.request().headers()["idempotency-key"]);
      await expect(page.getByText("Tenancy scheduled", { exact: true })).toBeVisible();
      const tenancy = q(activation.tenancyId);
      const readActivation = () => nativeSql(`begin read only;
        select jsonb_build_object('tenancy',jsonb_build_object('id',t.id,'status',t.status,'propertyId',t.property_id,'unitId',t.unit_id,
          'householdId',t.household_id,'leaseId',t.lease_id,'receivableAccountId',t.receivable_account_id,'startDate',t.possession_start),
          'lease',jsonb_build_object('id',l.id,'sourceVersionId',l.signed_document_version_id,'startDate',l.start_date,
            'executedAtPreserved',l.executed_at=a.closed_at,'rentMinor',l.rent_amount_minor,'currency',l.currency_code),
          'schedule',jsonb_build_object('id',s.id,'book',s.accounting_book_id,'receivableAccountId',s.receivable_account_id,
            'amountMinor',s.amount_minor,'currency',s.currency_code,'type',s.charge_type,'startsOn',s.starts_on,'nextRunOn',s.next_run_on),
          'householdMembers',(select jsonb_agg(jsonb_build_object('email',p.email,'primaryContact',m.is_primary_contact,
            'financiallyResponsible',m.is_financially_responsible)) from public.household_members m join public.people p
            on p.id=m.person_id and p.organization_id=m.organization_id
            where m.organization_id=t.organization_id and m.household_id=t.household_id),
          'documentTenancyId',(select d.tenancy_id from public.documents d where d.organization_id=t.organization_id and d.id=${q(selected.id)}),
          'receipt',(select i.response_body from private.idempotency_records i where i.organization_id=t.organization_id
            and i.actor_user_id=${q(owner.id)} and i.route='ActivateExistingLease' and i.state='completed'
            and i.idempotency_key=${q(activationKey)} and i.resource_id=t.id),
          'operationCount',(select count(*) from private.idempotency_records i where i.organization_id=t.organization_id and i.route='ActivateExistingLease'),
          'bindingAudit',(select jsonb_build_object('actor',e.actor_user_id,'after',e.after_data) from audit.audit_events e
            where e.organization_id=t.organization_id and e.resource_id=a.id and e.action_code='rental_agreement.bound_to_tenancy'),
          'scheduledAudits',(select count(*) from audit.audit_events e where e.organization_id=t.organization_id and e.resource_id=t.id
            and e.actor_user_id=${q(owner.id)} and e.action_code='tenancy.scheduled'),
          'scheduledEvents',(select count(*) from private.outbox_events e where e.organization_id=t.organization_id and e.aggregate_id=t.id
            and e.event_type='tenancy.scheduled'),
          'handoverRows',(select count(*) from private.tenancy_move_in h where h.organization_id=t.organization_id and h.tenancy_id=t.id),
          'handoverEvents',(select count(*) from private.tenancy_move_in_events h where h.tenancy_id=t.id))
        from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
        join public.charge_schedules s on s.organization_id=t.organization_id and s.tenancy_id=t.id
        join private.rental_agreements a on a.organization_id=t.organization_id and a.id=${id}
        where t.organization_id=${org} and t.id=${tenancy}; commit;`);
      const linked = readActivation();
      expect(linked).toEqual({
        tenancy: { id: activation.tenancyId, status: "scheduled", propertyId: property.id, unitId: rental.id, startDate: futureDate,
          householdId: activation.householdId, leaseId: activation.leaseId, receivableAccountId: activation.receivableAccountId },
        lease: { id: activation.leaseId, sourceVersionId: selected.versionId, startDate: futureDate, executedAtPreserved: true,
          rentMinor: 100000, currency: "USD" },
        schedule: { id: activation.chargeScheduleId, book: book.slice(1, -1), receivableAccountId: activation.receivableAccountId,
          amountMinor: 100000, currency: "USD", type: "rent", startsOn: futureDate, nextRunOn: futureDate },
        householdMembers: [{ email: renter.email, primaryContact: true, financiallyResponsible: true }],
        documentTenancyId: activation.tenancyId, receipt: activation, operationCount: 1,
        bindingAudit: { actor: owner.id, after: { tenancyId: activation.tenancyId, leaseId: activation.leaseId, sourceVersionId: selected.versionId } },
        scheduledAudits: 1, scheduledEvents: 1, handoverRows: 0, handoverEvents: 0,
      });
      expect(readHouseholdCount()).toBe(1);
      expect(readFiling()).toEqual({ ...filed, filing: { ...filed.filing, tenancyId: activation.tenancyId } });
      expect(await evidenceDigest()).toBe(filed.executionSha256);
      await expectPrivatePdf(renterPage, participantArtifact + "source", digest);
      expect((await outsidePage.request.get(participantArtifact + "evidence", { maxRedirects: 0 })).status()).toBe(404);
      await page.getByRole("link", { name: "Tenancy closeout", exact: true }).click();
      await page.getByRole("link", { name: "Move-in handover", exact: true }).click();
      const moveIn = `/app/tenancies/${activation.tenancyId}/move-in`;
      await expect(page).toHaveURL(moveIn);
      await expect(page.locator("#physical-handover").getByText("Scheduled", { exact: true })).toBeVisible();
      await expect(page.locator("#physical-handover").getByText("No handover recorded", { exact: true })).toBeVisible();
      expect(readActivation()).toEqual(linked);
      const activatedEffects = effects();
      expect(activatedEffects).toEqual({ ...before, leases: 1, tenancies: 1, chargeSchedules: 1 });
      await testInfo.attach("standalone-filed-agreement-activation", { contentType: "application/json", body: JSON.stringify({
        agreementId, activation, linked, effects: activatedEffects, rejectedRosterStatus: 409, outsidePropertyStatus: 403,
        physicalHandoverRecorded: false, privatePdfSha256: digest, executionSha256: filed.executionSha256,
      }, null, 2) });
    }, { timeout: 55_000 });
  } finally {
    await Promise.all([staffContext.close(), renterContext.close(), outsideContext.close()]);
  }
});
