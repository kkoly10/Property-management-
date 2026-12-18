import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const propertyPath = (id: string) => `/app/properties/${id}`;
const closeoutPath = (id: string) => `/app/tenancies/${id}/closeout`;
const conditionNote = "Protected fixture condition note";

test("a scoped operator sees actual handover separately from current, scheduled and historical leases", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  const { admin, predecessor, successor, password, org, primaryProperty, separateProperty, episode: original, read, command, sql } =
    await prepareLocalMaintenance({ successorRole: "maintenance_coordinator" });
  const localStorage = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const dates = read<{ today: string; currentStart: string; futureStart: string; futureEnd: string; oldStart: string; handback: string; oldEnd: string }>(`
    select jsonb_build_object('today',local_today,'currentStart',local_today-10,'futureStart',local_today+15,'futureEnd',local_today+45,
      'oldStart',local_today-60,'handback',local_today-20,'oldEnd',local_today+3)
    from (select (now() at time zone time_zone)::date local_today from public.properties where id=${quote(primaryProperty)}) local_dates;`);
  const uuid = () => quote(randomUUID());
  const json = (value: object) => `${quote(JSON.stringify(value))}::jsonb`;

  async function record(propertyId: string, unitCode: string, householdName: string, startDate: string, endDate: string) {
    const { unitId } = command(admin, `create_unit(${org},${quote(propertyId)},null,${quote(unitCode)},'Apartment',1,1,750,${uuid()})`) as { unitId: string };
    const documentId = randomUUID();
    const versionId = randomUUID();
    const documentTitle = `${householdName} · synthetic signed lease`;
    const file = Buffer.from(`%PDF-1.4\n% Disposable signed-record fixture ${versionId}\n%%EOF\n`);
    const digest = createHash("sha256").update(file).digest("hex");
    const path = `organizations/${org.slice(1, -1)}/unit/${unitId}/${versionId}/fixture.pdf`;
    const uploaded = await localStorage.storage.from("private-documents").upload(path, file, { contentType: "application/pdf" });
    expect(uploaded.error).toBeNull();
    // Supply clean evidence only to this disposable fixture. The property page does not run a scanner.
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${quote(documentId)},${org},${quote(propertyId)},${quote(unitId)},'signed_lease',${quote(documentTitle)},${quote(admin.id)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values
      (${quote(versionId)},${org},${quote(documentId)},1,'private-documents',${quote(path)},'application/pdf',${file.length},
        ${quote(digest)},'fixture.pdf',${quote(admin.id)},'clean');`);
    const household = { displayName: householdName, members: [{ firstName: "Synthetic", lastName: "Tenant",
      primaryContact: true, financiallyResponsible: true }] };
    const lease = { source: "operator_supplied", startDate, endDate, rentAmountMinor: 192700, currencyCode: "USD", rentFrequency: "monthly",
      signedDocumentId: documentId, signedDocumentVersionId: versionId };
    const { tenancyId, possessionStatus, signedDocumentVersionId } = command(admin, `activate_existing_lease(${org},${quote(propertyId)},
      ${quote(unitId)},${json(household)},${json(lease)},0,${quote(startDate)},${uuid()})`) as {
        tenancyId: string; possessionStatus: string; signedDocumentVersionId: string;
      };
    expect(signedDocumentVersionId).toBe(versionId);
    return { unitCode, unitId, tenancyId, possessionStatus, householdName, versionId, digest,
      download: `/api/v1/documents/${documentId}/download?versionId=${versionId}` };
  }

  const confirmed = await record(primaryProperty, "102", "Confirmed property household", dates.currentStart, dates.futureEnd);
  const scheduled = await record(primaryProperty, "103", "Scheduled property household", dates.futureStart, dates.futureEnd);
  const historical = await record(primaryProperty, "104", "Historical property household", dates.oldStart, dates.oldEnd);
  const restricted = await record(separateProperty, "201", "Restricted separate household", dates.currentStart, dates.futureEnd);
  expect(command(admin, `save_living_community_profile(${quote(separateProperty)},
    ${quote(`fixture-portal-${separateProperty.slice(0, 8)}`)},'Scoped fixture community','',
    'Scoped fixture community welcome',null,null,array[]::text[],array[]::text[],null,null,'draft',0,${uuid()})`))
    .toMatchObject({ status: "draft" });
  expect([confirmed.possessionStatus, scheduled.possessionStatus, historical.possessionStatus, restricted.possessionStatus])
    .toEqual(["active", "scheduled", "active", "active"]);
  for (const [tenancyId, handedOver] of [[confirmed.tenancyId, dates.today], [historical.tenancyId, dates.oldStart]]) {
    expect(command(admin, `record_tenancy_move_in(${org},${quote(tenancyId)},0,${uuid()},'handover',${quote(handedOver)},
      2,${quote(conditionNote)},true)`)).toMatchObject({ tenancyId, state: "handed_over", version: 1 });
  }
  expect(command(admin, `transition_tenancy_closeout(${org},${quote(historical.tenancyId)},'record_return',0,
    ${quote(dates.handback)},true,${uuid()})`)).toMatchObject({ state: "returned", returnedOn: dates.handback });

  const [propertyManager, inventoryReader] = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }),
    browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }),
  ]);
  try {
    const [page, restrictedPage] = await Promise.all([propertyManager.newPage(), inventoryReader.newPage()]);
    const selectedProperty = propertyPath(primaryProperty);
    const unitArea = page.getByRole("region", { name: "Units", exact: true });
    const unit = (code: string) => unitArea.locator("[data-mobile-record]").filter({ has: page.getByText(`Unit ${code}`, { exact: true }) });
    const residents = page.locator("#residents");
    const tenancy = (name: string) => residents.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
    const views = page.getByRole("navigation", { name: "Tenancy views" });

    await test.step("distinguish a confirmed handover, missing evidence and a scheduled-only unit", async () => {
      await signIn(page, predecessor.email, password, selectedProperty);
      await expect(page.getByRole("heading", { name: "Handoff fixture primary", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Record lease", exact: true }))
        .toHaveAttribute("href", `/app/leases/record?propertyId=${primaryProperty}`);
      await expect(page.getByRole("button", { name: "Add unit", exact: true })).toBeEnabled();
      await expect(page.getByRole("button", { name: "Publish resident portal", exact: true })).toBeEnabled();
      const metric = page.getByRole("region", { name: "Summary metrics" }).getByText("Confirmed handovers", { exact: true }).locator("..");
      await expect(metric.locator("[data-financial-value]")).toHaveText("1");
      await expect(metric.getByText("1 current without handover", { exact: true })).toBeVisible();
      await expect(unit("101").getByText("Handover not recorded", { exact: true })).toBeVisible();
      await expect(unit(confirmed.unitCode).getByText(`Handover confirmed · ${dates.today}`, { exact: true })).toBeVisible();
      await expect(unit(confirmed.unitCode).getByRole("link", { name: "Leasing", exact: true })).toHaveAttribute("href", `/app/rentals/${confirmed.unitId}`);
      await expect(unit(scheduled.unitCode).getByText("No current tenancy recorded", { exact: true })).toBeVisible();
      await expect(unit(scheduled.unitCode).getByText(`Next recorded start ${dates.futureStart}`, { exact: true })).toBeVisible();
      await expect(unit(scheduled.unitCode).getByText(scheduled.householdName, { exact: true })).toHaveCount(0);
      await expect(views.getByRole("link", { name: "Current (2)", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(tenancy("Fixture resident household").getByRole("link", { name: "Close out" })).toHaveAttribute("href", closeoutPath(original.tenancyId));
      await expect(tenancy(confirmed.householdName).getByText(`Handover confirmed ${dates.today}`, { exact: true })).toBeVisible();
      await expect(tenancy(confirmed.householdName).getByRole("link", { name: "Close out" })).toHaveAttribute("href", closeoutPath(confirmed.tenancyId));
      await expect(tenancy(scheduled.householdName)).toHaveCount(0);
      expect(await page.content()).not.toContain(conditionNote);
    });

    await test.step("follow the scheduled and historical views to the exact returned tenancy", async () => {
      await views.getByRole("link", { name: "Scheduled (1)", exact: true }).click();
      await expect(page).toHaveURL(`${baseURL}${selectedProperty}?tenancyView=scheduled#residents`);
      const upcoming = tenancy(scheduled.householdName);
      await expect(upcoming.getByText(`Scheduled start ${dates.futureStart}`, { exact: true })).toBeVisible();
      await expect(upcoming.getByText("Future term", { exact: true })).toBeVisible();
      await expect(upcoming.getByRole("link", { name: "Move-in" })).toHaveAttribute("href", `/app/tenancies/${scheduled.tenancyId}/move-in`);
      await expect(unit(scheduled.unitCode).getByText("No current tenancy recorded", { exact: true })).toBeVisible();
      await expect(tenancy(confirmed.householdName)).toHaveCount(0);

      await views.getByRole("link", { name: "History (1)", exact: true }).click();
      await expect(page).toHaveURL(`${baseURL}${selectedProperty}?tenancyView=history#residents`);
      const old = tenancy(historical.householdName);
      await expect(old.getByText(`Recorded term ${dates.oldStart} to ${dates.oldEnd}`, { exact: true })).toBeVisible();
      await expect(old.getByText(`Handback recorded ${dates.handback}`, { exact: true })).toBeVisible();
      const closeout = old.getByRole("link", { name: "View closeout" });
      await expect(closeout).toHaveAttribute("href", closeoutPath(historical.tenancyId));
      await closeout.click();
      await expect(page).toHaveURL(`${baseURL}${closeoutPath(historical.tenancyId)}`);
      await expect(page.getByRole("heading", { name: "Tenancy closeout", exact: true })).toBeVisible();
      await expect(page.getByText(/Historical property household · Handoff fixture primary · 104/)).toBeVisible();
    });

    await test.step("restrict sibling property and document records while preserving allowed inventory", async () => {
      const signed = await page.request.get(confirmed.download, { maxRedirects: 0 });
      expect(signed.status()).toBe(303);
      const storageUrl = new URL(signed.headers().location);
      expect(storageUrl.origin).toBe(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin);
      const exact = await page.request.get(storageUrl.href, { maxRedirects: 0 });
      expect(exact.status()).toBe(200);
      expect(createHash("sha256").update(await exact.body()).digest("hex")).toBe(confirmed.digest);
      expect((await page.request.get(restricted.download, { maxRedirects: 0 })).status()).toBe(404);
      await page.goto(propertyPath(separateProperty));
      await expect(page.getByText("This page could not be found.", { exact: true })).toBeVisible();
      expect(await page.content()).not.toContain(restricted.householdName);

      await signIn(restrictedPage, successor.email, password, propertyPath(separateProperty));
      await expect(restrictedPage.getByRole("heading", { name: "Handoff fixture separate", exact: true })).toBeVisible();
      const allowedUnit = restrictedPage.getByRole("region", { name: "Units", exact: true }).locator("[data-mobile-record]");
      await expect(allowedUnit.getByText("Unit 201", { exact: true })).toBeVisible();
      await expect(allowedUnit.getByText("Tenancy records restricted", { exact: true })).toBeVisible();
      await expect(restrictedPage.getByText("Tenancy records require resident and lease access to this property.", { exact: true })).toBeVisible();
      await expect(restrictedPage.getByText("Scoped fixture community welcome", { exact: true })).toBeVisible();
      await expect(restrictedPage.getByRole("link", { name: "Record lease", exact: true })).toHaveCount(0);
      await expect(restrictedPage.getByRole("button", { name: "Add unit", exact: true })).toHaveCount(0);
      await expect(restrictedPage.getByRole("button", { name: /Save draft|Publish resident portal|Publish changes/ })).toHaveCount(0);
      await expect(restrictedPage.getByRole("textbox", { name: "Community name", exact: true })).toHaveCount(0);
      await expect(restrictedPage.getByRole("navigation", { name: "Tenancy views" })).toHaveCount(0);
      expect(await restrictedPage.content()).not.toContain(restricted.householdName);
      expect(await restrictedPage.content()).not.toContain(restricted.versionId);
      expect((await restrictedPage.request.get(confirmed.download, { maxRedirects: 0 })).status()).toBe(404);
    });

    await testInfo.attach("property workspace scope and possession", {
      body: JSON.stringify({ current: 2, confirmed: 1, missingHandover: 1, scheduled: 1, history: 1,
        scheduledUnitHasNoCurrentTenancy: true, exactHistoricalCloseout: true, authorizedDocumentChecksum: true,
        siblingPropertyAndDocumentDenied: true, leaseRecordsRedactedForInventoryReader: true,
        propertyManagerControlsRetained: true, restrictedControlsHidden: true, authorizedCommunityReadRetained: true }, null, 2),
      contentType: "application/json",
    });
  } finally {
    await Promise.all([propertyManager.close(), inventoryReader.close()]);
  }
});
