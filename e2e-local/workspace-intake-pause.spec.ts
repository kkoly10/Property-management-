import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";
import { submittedNextActionFields } from "./submitted-next-action-form";

const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const databaseUrl = process.env.CRECY_WORKSPACE_INTAKE_E2E_DB_URL!;
const readinessPath = "/settings/organization-closure";
const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yckcAAAAASUVORK5CYII=", "base64");

function nativeSql<T>(statement: string): T {
  if (new URL(apiOrigin).hostname !== "127.0.0.1" || new URL(databaseUrl).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Workspace intake qualification requires a disposable loopback stack.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", databaseUrl, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return JSON.parse(result.stdout.trim() || "null") as T;
}

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const encoded = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(encoded)) throw new Error("Invalid synthetic enrollment secret.");
  const key = Buffer.alloc(Math.floor(encoded.length * 5 / 8));
  let bits = 0;
  let pending = 0;
  let offset = 0;
  for (const char of encoded) {
    pending = (pending << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[offset++] = pending >>> bits;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const index = hmac[hmac.length - 1] & 15;
  return String((hmac.readUInt32BE(index) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

async function prepareFixture() {
  const nonce = randomUUID().slice(0, 12);
  const email = `workspace-intake-${nonce}@example.invalid`;
  const password = `local-fixture-${randomUUID()}`;
  const title = `Synthetic intact rental ${nonce}`;
  const checksum = createHash("sha256").update(photo).digest("hex");
  const admin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const identity = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (identity.error || !identity.data.user?.email_confirmed_at) throw new Error("Synthetic owner creation failed.");
  const ownerId = identity.data.user.id;
  const { organizationId } = nativeSql<{ organizationId: string }>(`set role service_role;
    select public.create_organization_as_actor(${quote(ownerId)},'Synthetic intake workspace',${quote(`intake-${nonce}`)},'self_managing',
      'US','en-US','UTC','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${quote(randomUUID())});`);
  const owner = createClient(apiOrigin, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
  const session = await owner.auth.signInWithPassword({ email, password });
  expect(session.error).toBeNull();
  expect((await owner.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel).toBe("aal1");
  const command = <T>(call: string) => nativeSql<T>(`set role authenticated; set request.jwt.claim.sub=${quote(ownerId)}; select public.${call};`);
  const org = quote(organizationId);
  const book = command<{ operatingEntityId: string; accountingBookId: string }>(`create_operating_entity_and_book(
    ${org},'Synthetic Intake LLC','Synthetic Intake','US','company','USD','Fixture book',${quote(randomUUID())})`);
  const { propertyId } = command<{ propertyId: string }>(`create_property(${org},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
    'US_NATIONAL','Intake fixture property','single_family','50 Fixture Lane',null,'Richmond','VA','23220','US','UTC',${quote(randomUUID())})`);
  const property = quote(propertyId);
  const { unitId } = command<{ unitId: string }>(`create_unit(${org},${property},null,'A','Fixture unit',1,1,700,${quote(randomUUID())})`);
  const unit = quote(unitId);
  const [listingId, publicId, documentId, versionId] = Array.from({ length: 4 }, () => randomUUID());
  const objectPath = `organizations/${organizationId}/unit/${unitId}/${versionId}/fixture.png`;
  const uploaded = await admin.storage.from("private-documents").upload(objectPath, photo, { contentType: "image/png" });
  expect(uploaded.error).toBeNull();
  nativeSql(`begin;
    insert into public.rental_listings(id,public_id,organization_id,property_id,unit_id,title,summary,rent_amount_minor,currency_code,available_on,country_code)
      values(${quote(listingId)},${quote(publicId)},${org},${property},${unit},${quote(title)},'A synthetic rental for workspace intake qualification.',150000,'USD',current_date,'US');
    insert into public.documents(id,organization_id,property_id,unit_id,document_type,title)
      values(${quote(documentId)},${org},${property},${unit},'rental_listing_photo','Synthetic listing photo');
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
        size_bytes,sha256_hex,original_filename,upload_status)
      values(${quote(versionId)},${org},${quote(documentId)},1,'private-documents',${quote(objectPath)},'image/png',${photo.length},${quote(checksum)},'fixture.png','clean');
    insert into public.rental_listing_photos(organization_id,listing_id,document_version_id,sort_order)
      values(${org},${quote(listingId)},${quote(versionId)},0);
    commit;`);
  const published = await owner.rpc("set_rental_listing_status", { p_organization_id: organizationId, p_listing_id: listingId,
    p_expected_version: 1, p_status: "published", p_idempotency_key: randomUUID() });
  expect(published.error).toBeNull();
  expect(published.data).toMatchObject({ status: "published" });
  return { owner, ownerId, email, password, organizationId, listingId, publicId, versionId, title, checksum };
}

interface Lifecycle {
  status: string;
  admission: boolean;
  listing: { id: string; status: string; public_id: string; version: number };
  photo: { version: string; sha256: string };
  intake: { action: string; version: number; prior: string; next: string; owner: boolean; caseId: string | null; caseVersion: number | null }[];
  review: { caseId: string; version: number; state: string; readiness: { counts: { publishedListings: number } } | null }[];
  audit: { action: string; before: string; after: string; version: number; exactActorAndOperation: boolean }[];
  events: { action: string; status: string; version: number; exactOperation: boolean }[];
}

test("an MFA-verified owner pauses reviewed intake and separately restores the original workspace and shared listing", async ({ page, browser, baseURL }, testInfo) => {
  const postgres = nativeSql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const fixture = await prepareFixture();
  const org = quote(fixture.organizationId);
  const listingPath = `/l/${fixture.publicId}`;
  const mediaPath = `${listingPath}/media/0`;
  const snapshot = () => nativeSql<Lifecycle>(`begin read only;
    select jsonb_build_object('status',o.status,'admission',s.allows_new_work,
      'listing',to_jsonb(l),'photo',jsonb_build_object('version',dv.id,'sha256',dv.sha256_hex),
      'intake',coalesce((select jsonb_agg(jsonb_build_object('action',i.action,'version',i.version,'prior',i.prior_status,'next',i.next_status,
        'owner',i.actor_user_id=${quote(fixture.ownerId)},'caseId',i.review_case_id,'caseVersion',i.review_case_version) order by i.version)
        from private.workspace_intake_actions i where i.organization_id=o.id),'[]'),
      'review',coalesce((select jsonb_agg(jsonb_build_object('caseId',r.case_id,'version',r.case_version,'state',r.status,'readiness',r.readiness) order by r.case_version)
        from private.organization_closure_actions r where r.organization_id=o.id),'[]'),
      'audit',coalesce((select jsonb_agg(jsonb_build_object('action',a.action_code,'before',a.before_data->>'organizationStatus',
        'after',a.after_data->>'organizationStatus','version',a.after_data->'version',
        'exactActorAndOperation',a.actor_user_id=${quote(fixture.ownerId)} and a.action_code='workspace_intake.'||i.action
          and a.correlation_id=i.operation_id) order by a.after_data->'version')
        from audit.audit_events a left join private.workspace_intake_actions i on i.organization_id=a.organization_id and a.after_data->'version'=to_jsonb(i.version)
        where a.organization_id=o.id and a.resource_id=o.id and a.action_code in ('workspace_intake.pause','workspace_intake.resume')),'[]'),
      'events',coalesce((select jsonb_agg(jsonb_build_object('action',e.event_type,'status',e.payload->>'organizationStatus',
        'version',e.payload->'version','exactOperation',e.correlation_id=i.operation_id) order by e.payload->'version')
        from private.outbox_events e left join private.workspace_intake_actions i on i.organization_id=e.organization_id and e.payload->'version'=to_jsonb(i.version)
        where e.organization_id=o.id and e.aggregate_id=o.id and e.event_type in ('workspace_intake.pause','workspace_intake.resume')),'[]'))
    from public.organizations o join private.workspace_work_admission s on s.organization_id=o.id
      join public.rental_listings l on l.organization_id=o.id and l.id=${quote(fixture.listingId)}
      join public.rental_listing_photos p on p.organization_id=o.id and p.listing_id=l.id
      join public.document_versions dv on dv.organization_id=o.id and dv.id=p.document_version_id
    where o.id=${org}; commit;`);

  const anonymousContext = await browser.newContext({ baseURL });
  const anonymous = await anonymousContext.newPage();
  try {
    const original = snapshot();
    expect(original).toMatchObject({ status: "trial", admission: true,
      listing: { id: fixture.listingId, public_id: fixture.publicId, status: "published", version: 2 },
      photo: { version: fixture.versionId, sha256: fixture.checksum }, intake: [], review: [], audit: [], events: [] });
    const expectSharedListing = async () => {
      expect((await anonymous.goto(listingPath))?.status()).toBe(200);
      await expect(anonymous.getByRole("heading", { name: fixture.title, exact: true })).toBeVisible();
      const media = await anonymous.request.get(mediaPath);
      expect(media.ok()).toBe(true);
      expect(createHash("sha256").update(await media.body()).digest("hex")).toBe(fixture.checksum);
    };
    await expectSharedListing();

    const reviewed = await test.step("require the actual owner MFA and save an exact review", async () => {
      await signIn(page, fixture.email, fixture.password, readinessPath);
      await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Pause workspace intake" })).toHaveCount(0);
      expect((await fixture.owner.rpc("get_workspace_intake_control", { p_organization_id: fixture.organizationId })).error?.message)
        .toBe("MFA_REQUIRED");
      await page.getByRole("link", { name: "Continue to security check" }).click();
      await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === readinessPath);
      await page.getByRole("button", { name: "Set up authenticator" }).click();
      await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
      const secret = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
      if (!secret) throw new Error("Synthetic authenticator enrollment secret missing.");
      const remaining = 30_000 - Date.now() % 30_000;
      if (remaining < 1_500) await sleep(remaining + 150);
      await page.getByLabel("Six-digit code").fill(authenticatorCode(secret));
      await page.getByRole("button", { name: "Verify and continue" }).click();
      await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(page).toHaveURL(readinessPath);
      await expect(page.getByText("Record the current readiness before pausing intake.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Pause workspace intake" })).toHaveCount(0);
      await page.getByRole("button", { name: "Request closure review" }).click();
      await expect(page.getByText(/^Review requested/)).toBeVisible();
      await page.getByRole("button", { name: "Record current readiness" }).click();
      await expect(page.getByText(/^Readiness reviewed/)).toBeVisible();
      const current = snapshot().review.at(-1);
      expect(current).toMatchObject({ version: 2, state: "reviewed", readiness: { counts: { publishedListings: 1 } } });
      if (!current) throw new Error("Missing reviewed closure case.");
      const denied = await fixture.owner.rpc("record_workspace_intake_action", { p_organization_id: fixture.organizationId,
        p_expected_version: 0, p_review_case_id: current.caseId, p_review_case_version: current.version,
        p_action: "pause", p_operation_id: randomUUID(), p_confirmed: true });
      expect(denied.error?.message).toBe("MFA_REQUIRED");
      expect(snapshot()).toMatchObject({ status: "trial", admission: true, intake: [], audit: [], events: [] });
      return current;
    });

    await test.step("recover the same reviewed pause after a lost reply and keep the original listing and photo", async () => {
      const pause = page.getByRole("button", { name: "Pause workspace intake", exact: true });
      const form = page.locator("form").filter({ has: pause });
      const confirmation = form.getByRole("checkbox", { name: "I checked for external occupancy, rent and signing responsibilities." });
      await confirmation.check();
      const submitted = await form.evaluate((node) => Object.fromEntries(new FormData(node as HTMLFormElement)));
      expect(submitted).toMatchObject({ organizationId: fixture.organizationId, expectedActorId: fixture.ownerId, intakeVersion: "0",
        caseId: reviewed.caseId, caseVersion: String(reviewed.version), intakeAction: "pause", confirmed: "on",
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) });

      const matchesPage = (url: URL) => url.href === new URL(readinessPath, baseURL).href;
      const attempts: { action: string; fields: Record<string, string> }[] = [];
      let pausedBeforeLoss: Lifecycle | undefined;
      await page.route(matchesPage, async (route) => {
        const request = route.request();
        const action = request.headers()["next-action"];
        if (request.method() !== "POST" || !action) return route.continue();
        const fields = await submittedNextActionFields(request);
        expect(fields).toEqual(submitted);
        attempts.push({ action, fields });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.status()).toBe(200);
        expect(response.headers()["x-action-redirect"]).toBeUndefined();
        if (attempts.length === 1) {
          pausedBeforeLoss = snapshot();
          expect(pausedBeforeLoss).toMatchObject({ status: "closing", admission: false, intake: [expect.objectContaining({ version: 1, action: "pause" })],
            audit: [expect.objectContaining({ action: "workspace_intake.pause", exactActorAndOperation: true })],
            events: [expect.objectContaining({ action: "workspace_intake.pause", exactOperation: true })] });
          expect(nativeSql<boolean>(`begin read only; select to_json(count(*)=1) from private.workspace_intake_actions
            where organization_id=${org} and operation_id=${quote(fields.operationId)} and version=1; commit;`)).toBe(true);
          await route.abort("connectionreset");
        } else {
          await route.fulfill({ response });
        }
      });
      try {
        await pause.click();
        await expect(page.getByRole("alert").filter({ hasText: "We couldn’t confirm the intake change." })).toBeVisible();
        await expect(confirmation).toBeDisabled();
        const retry = page.getByRole("button", { name: "Retry the same pause", exact: true });
        await expect(retry).toBeFocused();
        await retry.click();
        await expect(page.getByRole("heading", { name: "Workspace intake is paused" })).toBeVisible();
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toEqual(attempts[0]);
        expect(snapshot()).toEqual(pausedBeforeLoss);
        await testInfo.attach("workspace intake operation replay", {
          body: JSON.stringify({ exactPauseAfterLostResponse: true, submitted, pausedBeforeLoss }, null, 2),
          contentType: "application/json",
        });
      } finally {
        await page.unroute(matchesPage);
      }
      await expect(page.getByText(/^Workspace status Closing/)).toBeVisible();
      expect((await anonymous.goto(listingPath))?.status()).toBe(404);
      await expect(anonymous.getByRole("heading", { name: fixture.title, exact: true })).toHaveCount(0);
      expect((await anonymous.request.get(mediaPath)).status()).toBe(404);
      expect(snapshot()).toMatchObject({ status: "closing", admission: false,
        intake: [{ action: "pause", version: 1, prior: "trial", next: "closing", owner: true, caseId: reviewed.caseId, caseVersion: reviewed.version }] });
      expect(snapshot().listing).toEqual(original.listing);
      expect(snapshot().photo).toEqual(original.photo);
    });

    await test.step("cancel review separately, then resume and restore the exact previous state", async () => {
      await page.getByRole("button", { name: "Cancel closure review" }).click();
      await expect(page.getByText(/^Review canceled/)).toBeVisible();
      await expect(page.getByRole("heading", { name: "Workspace intake is paused" })).toBeVisible();
      expect((await anonymous.goto(listingPath))?.status()).toBe(404);
      const canceled = snapshot();
      expect(canceled).toMatchObject({ status: "closing", admission: false });
      expect(canceled.review.at(-1)).toMatchObject({ caseId: reviewed.caseId, version: 3, state: "canceled" });
      expect(canceled.review[1]).toEqual(reviewed);
      expect(canceled.intake).toHaveLength(1);
      const denied = await fixture.owner.rpc("record_workspace_intake_action", { p_organization_id: fixture.organizationId,
        p_expected_version: 1, p_review_case_id: null, p_review_case_version: null,
        p_action: "resume", p_operation_id: randomUUID(), p_confirmed: true });
      expect(denied.error?.message).toBe("MFA_REQUIRED");
      await page.getByRole("checkbox", { name: "I confirm that the workspace can accept new work." }).check();
      await page.getByRole("button", { name: "Resume workspace intake" }).click();
      await expect(page.getByText(/^Workspace status Trial/)).toBeVisible();
      await expect(page.getByText(/^Review canceled/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Resume workspace intake" })).toHaveCount(0);
      await expectSharedListing();
      const restored = snapshot();
      expect(restored).toEqual({ ...canceled, status: original.status, admission: original.admission, listing: original.listing, photo: original.photo,
        intake: [...canceled.intake, { action: "resume", version: 2, prior: "closing", next: "trial", owner: true, caseId: null, caseVersion: null }],
        audit: [{ action: "workspace_intake.pause", before: "trial", after: "closing", version: 1, exactActorAndOperation: true },
          { action: "workspace_intake.resume", before: "closing", after: "trial", version: 2, exactActorAndOperation: true }],
        events: [{ action: "workspace_intake.pause", status: "closing", version: 1, exactOperation: true },
          { action: "workspace_intake.resume", status: "trial", version: 2, exactOperation: true }],
      });
      await page.reload();
      await expect(page.getByText(/^Workspace status Trial/)).toBeVisible();
      expect(snapshot()).toEqual(restored);
      const file = testInfo.outputPath("workspace-intake-pause-evidence.json");
      await writeFile(file, JSON.stringify({ postgres, assurance: "aal1 denied pause and resume; browser TOTP accepted",
        workspace: [original.status, canceled.status, restored.status], admission: [original.admission, canceled.admission, restored.admission],
        listingHTTP: [200, 404, 200], pausedMediaHTTP: 404, listingRecordPreserved: true, photoBytesPreserved: true,
        review: restored.review.map(({ version, state }) => ({ version, state })),
        intake: restored.intake.map(({ version, action, caseVersion }) => ({ version, action, caseVersion })),
        audit: restored.audit, events: restored.events }, null, 2) + "\n");
      await testInfo.attach("workspace intake lifecycle", { path: file, contentType: "application/json" });
    });
  } finally {
    await anonymousContext.close();
  }
});

test("an MFA-verified owner pages pending signatures and opens the exact delivery blocking intake pause", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3239");
  await page.setViewportSize({ width: 390, height: 844 });
  const postgres = nativeSql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const fixture = await prepareFixture();
  const org = quote(fixture.organizationId);
  const propertyId = nativeSql<string>(`select to_json(property_id) from public.rental_listings where id=${quote(fixture.listingId)};`);
  const records = Array.from({ length: 28 }, (_, index) => ({
    position: index + 1, document_id: randomUUID(), version_id: randomUUID(), delivery_id: randomUUID(),
    title: `Synthetic signature notice ${index + 1}`,
  }));
  const oldest = records[0];
  const stale = records[2];
  const expired = records[27];
  nativeSql(`begin;
    create temporary table closure_signature_fixtures on commit drop as
      select * from jsonb_to_recordset(${quote(JSON.stringify(records))}::jsonb)
      as seed(position integer, document_id uuid, version_id uuid, delivery_id uuid, title text);
    insert into public.documents(id,organization_id,property_id,document_type,title)
      select document_id,${org},${quote(propertyId)},'notice',title from closure_signature_fixtures;
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,upload_status)
      select version_id,${org},document_id,1,'private-documents',version_id::text,'application/pdf',
        32,repeat('b',64),'notice.pdf','clean' from closure_signature_fixtures;
    insert into public.document_deliveries(id,organization_id,document_version_id,recipient_user_id,
      delivery_channel,status,signature_requested_at,expires_at)
      select delivery_id,${org},version_id,${quote(fixture.ownerId)},'portal','delivered',
        now()-make_interval(mins=>32-position),now()+case when position=28 then interval '-1 minute' else interval '1 day' end
      from closure_signature_fixtures;
    commit;`);

  const path = `${readinessPath}/signatures`;
  await signIn(page, fixture.email, fixture.password, path);
  await expect(page.getByRole("link", { name: "Continue to security check" })).toBeVisible();
  await expect(page.getByText(oldest.title, { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Continue to security check" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === path);
  await enrollLocalAuthenticator(page);
  await expect(page).toHaveURL(path);

  await page.getByRole("link", { name: "Back to closure readiness" }).click();
  await page.getByRole("button", { name: "Request closure review" }).click();
  await expect(page.getByText(/^Review requested/)).toBeVisible();
  await page.getByRole("button", { name: "Record current readiness" }).click();
  await expect(page.getByText(/^Readiness reviewed/)).toBeVisible();
  await expect(page.getByText("Resolve occupancy, rent schedules and pending signatures first.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause workspace intake" })).toHaveCount(0);
  const snapshot = () => nativeSql(`begin read only;
    select jsonb_build_object('status',o.status,'intake',(select count(*) from private.workspace_intake_actions i where i.organization_id=o.id),
      'deliveries',(select jsonb_agg(to_jsonb(d) order by d.id) from public.document_deliveries d where d.organization_id=o.id),
      'audits',(select count(*) from audit.audit_events a where a.organization_id=o.id),
      'events',(select count(*) from private.outbox_events e where e.organization_id=o.id),
      'notifications',(select count(*) from private.notification_jobs n where n.organization_id=o.id))
    from public.organizations o where o.id=${org}; commit;`);
  const beforeReads = snapshot();
  expect(beforeReads).toMatchObject({ status: "trial", intake: 0, notifications: 0 });
  const pending = page.getByRole("link", { name: "Pending document signatures", exact: true });
  await expect(pending).toHaveAttribute("href", path);
  await expect(pending.locator("xpath=../following-sibling::dd")).toHaveText("27");
  await pending.click();

  const list = page.getByRole("list", { name: "Pending signature requests" });
  await expect(list.getByRole("listitem")).toHaveCount(25);
  await expect(list.getByRole("heading", { name: expired.title, exact: true })).toHaveCount(0);
  await expect(list.getByRole("heading", { name: oldest.title, exact: true })).toHaveCount(0);
  const olderPage = `${path}?after=${stale.delivery_id}`;
  await expect(page.getByRole("link", { name: "Next page", exact: true })).toHaveAttribute("href", olderPage);
  await page.getByRole("link", { name: "Next page", exact: true }).press("Enter");
  await expect(page).toHaveURL(olderPage);
  await expect(list.getByRole("listitem")).toHaveCount(2);
  const oldestRow = list.getByRole("listitem").filter({ has: page.getByRole("heading", { name: oldest.title, exact: true }) });
  const delivery = `/app/documents/${oldest.document_id}/deliveries?delivery=${oldest.delivery_id}`;
  const reviewDelivery = oldestRow.getByRole("link", { name: "Review delivery status" });
  await expect(reviewDelivery).toHaveAttribute("href", delivery);
  await reviewDelivery.press("Enter");
  await expect(page).toHaveURL(delivery);
  await expect(page.getByRole("heading", { name: "Delivery status", exact: true })).toBeVisible();
  await expect(page.getByText(oldest.title, { exact: true })).toBeVisible();
  expect(snapshot()).toEqual(beforeReads);

  nativeSql(`update public.document_deliveries set expires_at=now()-interval '1 minute'
    where id=${quote(stale.delivery_id)} and organization_id=${org};`);
  const afterFixtureExpiry = snapshot();
  await page.goto(olderPage);
  await expect(page.getByText("This pending signature page is unavailable", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "First page", exact: true })).toHaveAttribute("href", path);
  await expect(list).toHaveCount(0);
  await page.getByRole("link", { name: "First page", exact: true }).press("Enter");
  await expect(page).toHaveURL(path);
  await expect(list.getByRole("heading", { name: stale.title, exact: true })).toHaveCount(0);
  expect(snapshot()).toEqual(afterFixtureExpiry);
  await testInfo.attach("pending-signature-intake-blockers", { contentType: "application/json", body: JSON.stringify({
    postgres, viewportWidth: 390, organizationId: fixture.organizationId, totalBeforeExpiry: 27, pageSizes: [25, 2], olderPage, delivery,
    exactDeliveryId: oldest.delivery_id, expiredCursorRecovered: true, readSideEffects: false, intakeRemainedBlocked: true,
  }) });
});
