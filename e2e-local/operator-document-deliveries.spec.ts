import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const path = "/app/documents";
const label = "Older access instructions";

test("document register reaches the exact old version and its scoped delivery receipts", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3250");
  const { admin, predecessor, successor, resident, password, org, property, separateProperty, nextStaff, read, command, sql } =
    await prepareLocalMaintenance({ successorRole: "maintenance_coordinator" });
  const target = randomUUID();
  const firstVersion = randomUUID();
  const latestVersion = randomUUID();
  const outside = randomUUID();
  const key = () => quote(randomUUID());
  const receiptProvider = randomUUID();
  const syntheticEvent = `fixture_documents_browser_${randomUUID()}`;
  const residentPerson = read<string>(`select to_json(relationship_id) from public.user_relationships where organization_id=${org}
    and user_id=${quote(resident.id)} and relationship_type='resident_person';`);
  const versionValues = (docId: string, versionId: string, version: number, filename: string) =>
    `(${quote(versionId)},${org},${quote(docId)},${version},'private-documents',${quote(`documents-browser/${versionId}.pdf`)},
      'application/pdf',100,repeat('a',64),${quote(filename)},${quote(admin.id)},'clean')`;
  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by,created_at) values
      (${quote(target)},${org},${property},'policy',${quote(label)},${quote(admin.id)},now()-interval '2 days'),
      (${quote(outside)},${org},${quote(separateProperty)},'policy','Separate property document',${quote(admin.id)},now());
    insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
      size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values
      ${versionValues(target, firstVersion, 1, "access-original.pdf")},${versionValues(target, latestVersion, 2, "access-current.pdf")},
      ${versionValues(outside, randomUUID(), 1, "outside.pdf")};
    with tied as (
      insert into public.documents(organization_id,property_id,document_type,title,created_by,created_at)
      select ${org},${property},'policy','Tied document '||n,${quote(admin.id)},now()-interval '1 day'
      from generate_series(1,30) n returning id
    )
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
      sha256_hex,original_filename,uploaded_by,upload_status)
    select ${org},id,1,'private-documents','documents-browser/'||id||'.pdf','application/pdf',100,repeat('b',64),
      'tied.pdf',${quote(admin.id)},'clean' from tied;`);
  const { documentDeliveryId: portalId } = command(predecessor, `deliver_document_with_purpose(${org},${quote(firstVersion)},
    'resident_person',${quote(residentPerson)},'portal',null,${key()},false)`, "aal1");
  const expected = read<string[]>(`select jsonb_agg(id order by created_at desc,id desc) from public.documents d
    where d.organization_id=${org} and d.property_id=${property} and exists(select 1 from public.document_versions v where v.document_id=d.id);`);
  expect(expected.length).toBeGreaterThan(25);
  expect(expected.length).toBeLessThan(50);
  expect(expected.at(-1)).toBe(target);

  const history = `${path}/${target}/deliveries`;
  const contexts = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }),
    browser.newContext({ baseURL, viewport: { width: 880, height: 920 } }),
  ]);
  try {
    const [operator, reader] = await Promise.all(contexts.map((context) => context.newPage()));
    await signIn(operator, predecessor.email, password, path);
    const documentList = operator.getByRole("list", { name: "Documents" });
    const pageIds = () => documentList.locator('a[href*="documentId="]').evaluateAll((links) => links.map((link) => new URL(link.getAttribute("href")!, window.location.href).searchParams.get("documentId")));
    await expect(operator.getByRole("link", { name: `All (${expected.length})`, exact: true })).toHaveAttribute("aria-current", "page");
    expect(await pageIds()).toEqual(expected.slice(0, 25));
    await expect(documentList.getByText(label, { exact: true })).toHaveCount(0);
    await operator.getByRole("link", { name: "Next page", exact: true }).click();
    await expect(documentList.getByRole("link", { name: label, exact: true })).toBeVisible();
    expect(await pageIds()).toEqual(expected.slice(25));
    await expect(operator.getByRole("link", { name: `All (${expected.length})`, exact: true })).toBeVisible();
    await documentList.getByRole("link", { name: label, exact: true }).click();
    await expect(operator).toHaveURL((url) => url.searchParams.get("documentId") === target);
    await expect(documentList.getByRole("listitem")).toHaveCount(1);
    await expect(documentList.getByText(/v2 · access-current\.pdf/)).toBeVisible();
    await expect(documentList.getByRole("link", { name: "Download", exact: true }))
      .toHaveAttribute("href", `/api/v1/documents/${target}/download?versionId=${latestVersion}`);
    await expect(documentList.getByRole("link", { name: `Delivery history for ${label}` })).toHaveAttribute("href", history);

    const countDocumentDeliveries = () => read<number>(`select to_json(count(*)) from public.document_deliveries where organization_id=${org};`);
    const beforePicker = countDocumentDeliveries();
    await operator.getByRole("button", { name: "Deliver", exact: true }).click();
    const picker = operator.getByLabel("Recipient", { exact: true });
    await expect(picker.getByRole("option", { name: "Fixture Resident", exact: true })).toHaveAttribute("value", `resident_person:${residentPerson}`);
    await expect(picker.getByRole("option", { name: "Fixture owner A", exact: true })).toBeAttached();
    expect(countDocumentDeliveries()).toBe(beforePicker);
    await picker.selectOption(`resident_person:${residentPerson}`);
    await operator.getByLabel("How to send", { exact: true }).selectOption("email");
    const result = operator.waitForResponse((res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/api/v1/document-deliveries");
    await operator.getByRole("button", { name: "Send", exact: true }).click();
    const response = await result;
    expect(response.status(), await response.text()).toBe(201);
    const sent = await response.json() as { documentDeliveryId: string; documentVersionId: string; status: string };
    expect(sent).toMatchObject({ documentVersionId: latestVersion, status: "queued" });
    const detail = `${history}?delivery=${sent.documentDeliveryId}`;
    await operator.getByRole("link", { name: "View delivery status", exact: true }).click();
    await expect(operator).toHaveURL(new URL(detail, baseURL).href);
    await expect(operator.getByText("Email queued", { exact: true })).toBeVisible();

    // Settle only this fixture's queue item in local PostgreSQL. No mail transport is invoked.
    const jobId = read<string>(`select to_json(id) from private.notification_jobs where organization_id=${org}
      and channel='email' and idempotency_key=${quote(`document-delivery:${sent.documentDeliveryId}`)};`);
    const run = key();
    const claimed = read<{ jobs: Array<{ notificationJobId: string }> }>(`select private.claim_notification_job_batch('email',1,${run},${quote(jobId)},true);`);
    expect(claimed.jobs.map((job) => job.notificationJobId)).toEqual([jobId]);
    expect(read<{ status: string }>(`set role service_role; select public.complete_notification_attempt(${quote(jobId)},${run},'relay',${quote(receiptProvider)});`).status).toBe("sent");
    await operator.reload();
    await expect(operator.getByText("Accepted by email provider", { exact: true })).toBeVisible();
    expect(read<boolean>(`set role service_role; select to_jsonb(public.record_resend_notification_event(${quote(syntheticEvent)},${quote(receiptProvider)},'delivered',now()));`)).toBe(true);
    await testInfo.attach("synthetic-email-receipt", {
      body: JSON.stringify({ organizationId: org.slice(1, -1), receiptId: sent.documentDeliveryId, jobId, receiptProvider, syntheticEvent }),
      contentType: "application/json",
    });
    await operator.reload();
    await expect(operator.getByText("Delivered to mail server", { exact: true })).toBeVisible();
    await expect(operator.getByText(/Version 2 · Resident/)).toBeVisible();
    await expect(operator.getByText(receiptProvider, { exact: false })).toHaveCount(0);
    await operator.getByRole("link", { name: "All deliveries", exact: true }).click();
    const records = operator.getByRole("list", { name: "Recorded deliveries" });
    await expect(records.getByRole("listitem")).toHaveCount(2);
    await expect(records.getByText("Published to portal", { exact: true })).toBeVisible();
    await expect(records.getByText("Delivered to mail server", { exact: true })).toBeVisible();
    await records.getByRole("link", { name: "View delivery status for version 1, portal delivery", exact: true }).click();
    await expect(operator).toHaveURL(new URL(`${history}?delivery=${portalId}`, baseURL).href);
    await expect(operator.getByText(/Version 1 · Resident/)).toBeVisible();
    await expect.poll(() => operator.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await operator.screenshot({ path: testInfo.outputPath("390px-original-portal-receipt.png"), fullPage: true });

    await signIn(reader, successor.email, password, path);
    await expect(reader.getByRole("link", { name: "Separate property document", exact: true })).toBeVisible();
    await expect(reader.getByRole("link", { name: label, exact: true })).toHaveCount(0);
    expect((await reader.goto(detail))?.status()).toBe(404);
    command(admin, `replace_staff_property_scopes(${quote(nextStaff.membershipId)},array[${property}]::uuid[],${nextStaff.version},
      'Check the scoped document reader',${key()})`);
    await reader.goto(`${path}?documentId=${target}`);
    await expect(reader.getByText(label, { exact: true })).toBeVisible();
    await expect(reader.getByRole("link", { name: "Download", exact: true })).toBeVisible();
    await expect(reader.getByRole("link", { name: /Delivery history/ })).toHaveCount(0);
    await expect(reader.getByRole("button", { name: "Deliver", exact: true })).toHaveCount(0);
    expect((await reader.goto(detail))?.status()).toBe(404);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
