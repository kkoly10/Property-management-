import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { prepareMaintenancePostgresFixture, quote } from "../scripts/maintenance-postgres-fixture.mjs";

const databaseUrl = process.env.CRECY_MANAGEMENT_AGREEMENT_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function localSql(url: string, statement: string) {
  if (url !== databaseUrl || new URL(url).hostname !== "127.0.0.1" || new URL(apiOrigin).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Management agreement qualification requires its selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", url, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return result.stdout.trim();
}

function syntheticPdf(title: string) {
  let file = `%PDF-1.4\n% Synthetic ${title}\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(file);
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n `;
  });
  const xref = Buffer.byteLength(file);
  return Buffer.from(`${file}xref\n0 4\n0000000000 65535 f \n${offsets.join("\n")}\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const value = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(value)) throw new Error("Invalid synthetic enrollment secret format.");
  const key = Buffer.alloc(Math.floor(value.length * 5 / 8));
  let bits = 0;
  let pending = 0;
  let position = 0;
  for (const char of value) {
    pending = (pending << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[position++] = pending >>> bits;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  return String((hmac.readUInt32BE(hmac[hmac.length - 1] & 0xf) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

async function signIn(page: Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.goto(next);
}

test("an operator reviews exact management agreements without affecting owner statement accounting", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3184");
  const read = <T>(statement: string) => JSON.parse(localSql(databaseUrl, statement)) as T;
  expect(localSql(databaseUrl, "show server_version;")).toMatch(/^17\./);
  expect(localSql(databaseUrl, `select has_table_privilege('authenticated','public.owner_entities','select')
    or has_table_privilege('authenticated','public.ownership_interests','select');`)).toBe("f");
  const localAdmin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const password = `fixture-${randomUUID()}`;
  const identities = [];
  for (const label of ["admin", "reader", "foreign-staff", "owner-a", "owner-b", "resident"]) {
    const email = `management-${label}-${nonce}@example.invalid`;
    const result = await localAdmin.auth.admin.createUser({ email, password, email_confirm: true });
    if (!result.data.user?.email_confirmed_at || result.error) throw new Error(`Could not create synthetic identity ${label}.`);
    identities.push({ id: result.data.user.id, email });
  }
  const { admin, predecessor, successor, owners, property, primaryProperty, separateProperty, episode, book, org, today, command }
    = prepareMaintenancePostgresFixture(localSql, databaseUrl, identities);
  const ownerId = owners[0].ownerEntityId;
  const ownerPath = `/app/owners/${ownerId}`;
  const registerPath = `${ownerPath}/management-agreements?property=${primaryProperty}`;
  const propertyDate = localSql(databaseUrl, `select (now() at time zone time_zone)::date from public.properties where id=${property};`);
  const generated = read<{ generatedCount: number }>(`set role service_role; select public.generate_recurring_charges(${quote(today)},
    array[${quote(episode.chargeScheduleId)}]::uuid[],${quote(`management-browser-rent-${nonce}`)});`);
  expect(generated.generatedCount).toBe(1);
  const statement = () => command(admin, `get_owner_statement_draft(${org},${book},${quote(ownerId)},${property},${quote(today)},${quote(today)})`);
  const postingInputs = () => read<Record<string, unknown>>(`select jsonb_build_object(
    'charges',(select jsonb_agg(to_jsonb(c) order by c.id) from public.charges c where c.organization_id=${org}),
    'transactions',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
    'payments',(select count(*) from public.payments where organization_id=${org}),
    'attempts',(select count(*) from public.payment_attempts where organization_id=${org}),
    'remittances',(select count(*) from public.owner_remittance_records where organization_id=${org}),
    'snapshots',(select count(*) from reporting.owner_statement_snapshots where organization_id=${org}));`);
  const originalStatement = statement();
  const baseline = postingInputs();
  expect(originalStatement).toMatchObject({ incomeMinor: 55000, managementFeeMinor: 0, netOwnerPositionMinor: 55000 });
  expect(originalStatement.sha256Hex).toMatch(/^[0-9a-f]{64}$/);
  expect(baseline.transactions).toHaveLength(1);
  expect(baseline.entries).toHaveLength(2);

  const operator = await browser.newContext({ baseURL, viewport: { width: 414, height: 900 } });
  const reader = await browser.newContext({ baseURL });
  const outsider = await browser.newContext({ baseURL });
  const [page, readerPage, outsiderPage] = await Promise.all([operator.newPage(), reader.newPage(), outsider.newPage()]);
  type Upload = { title: string; documentId: string; versionId: string; bytes: Buffer; sha256: string };
  const upload = async (title: string, site: string): Promise<Upload> => {
    const bytes = syntheticPdf(title);
    await page.goto("/app/documents");
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Document type").selectOption("management_agreement");
    await page.getByLabel("Location").selectOption(site);
    await page.locator("#document-file").setInputFiles({ name: `${title.toLowerCase().replaceAll(" ", "-")}.pdf`,
      mimeType: "application/pdf", buffer: bytes });
    const finalized = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/documents/finalize");
    await page.getByRole("button", { name: "Upload securely" }).click();
    const result = await finalized;
    expect(result.status(), await result.text()).toBe(201);
    const { documentId, versionId } = await result.json();
    expect(versionId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByText(/The document is quarantined/)).toBeVisible();
    return { title, documentId, versionId, bytes, sha256: hash(bytes) };
  };
  const processScans = (uploads: Upload[]) => {
    const run = `management-agreement-${nonce}`;
    const claimed = read<{ jobs: { documentVersionId: string; documentScanJobId: string }[] }>(
      `set role service_role; select public.claim_document_scan_jobs(10,${quote(run)});`,
    );
    for (const file of uploads) {
      const job = claimed.jobs.find((candidate) => candidate.documentVersionId === file.versionId);
      expect(job, `No local scan job for ${file.title}`).toBeDefined();
      localSql(databaseUrl, `set role service_role; select public.complete_document_scan_attempt(${quote(job!.documentScanJobId)},
        ${quote(run)},'clean',${quote(file.sha256)},'connected_fixture',${quote(randomUUID())});`);
    }
  };
  const downloadPath = (file: Upload) => `/api/v1/documents/${file.documentId}/download?versionId=${file.versionId}`;
  const openReview = async (label: string, file: Upload, reason?: string) => {
    const button = page.getByRole("button", { name: label, exact: true });
    const form = page.locator("form").filter({ has: button });
    await form.getByRole("combobox", { name: "Signed agreement PDF", exact: true }).selectOption(file.versionId);
    await expect(form.getByRole("link", { name: "Review this exact PDF" })).toHaveAttribute("href", downloadPath(file));
    const downloaded = await page.request.get(downloadPath(file));
    expect(downloaded.ok()).toBe(true);
    expect(await downloaded.body()).toEqual(file.bytes);
    await form.getByLabel("Signed on").fill(propertyDate);
    await form.getByLabel("Effective from").fill(propertyDate);
    if (reason) await form.getByLabel("Reason").fill(reason);
    await form.getByRole("checkbox", { name: /I reviewed this exact PDF/ }).check();
    const priorReceipt = new URL(page.url()).searchParams.get("saved");
    await button.click();
    await expect(page).toHaveURL((url) => {
      const nextReceipt = url.searchParams.get("saved");
      return nextReceipt !== null && nextReceipt !== priorReceipt;
    });
    await expect(page.getByRole("status").filter({ hasText: "Agreement evidence saved." })).toBeVisible();
  };

  try {
    await test.step("open the normal scoped owner detail and require browser MFA", async () => {
      await signIn(page, admin.email, password, "/app/owners");
      await page.getByRole("link", { name: /Fixture owner A/ }).click();
      await expect(page).toHaveURL((url) => url.pathname === ownerPath);
      await page.getByRole("link", { name: "Management agreements", exact: true }).click();
      await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === registerPath);
      await expect(page.getByRole("heading", { name: "Management agreements", exact: true })).toBeVisible();
      await expect(page.getByText(/Verify with your authenticator to record/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Record reviewed agreement" })).toHaveCount(0);
      await page.goto(`/settings/security/mfa?returnTo=${encodeURIComponent(registerPath)}`);
      await page.getByRole("button", { name: "Set up authenticator" }).click();
      await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
      const factor = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
      if (!factor) throw new Error("The synthetic enrollment secret was not rendered.");
      await page.getByLabel("Six-digit code").fill(authenticatorCode(factor));
      await page.getByRole("button", { name: "Verify and continue" }).click();
      await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Record an externally signed agreement" })).toBeVisible();
    });

    const original = await upload("Synthetic original agreement", primaryProperty);
    const replacement = await upload("Synthetic replacement agreement", primaryProperty);
    const sibling = await upload("Synthetic other property agreement", separateProperty);
    await test.step("hold quarantined bytes and admit only the selected property's clean versions", async () => {
      await page.goto(registerPath);
      await expect(page.getByText("No clean matching PDF is available.")).toBeVisible();
      expect((await page.request.get(downloadPath(original))).status()).toBe(404);
      expect(command(admin, `get_management_agreement_evidence(${org},${property},${quote(ownerId)})`).records).toHaveLength(0);
      processScans([original, replacement, sibling]);
      // These unselected rows qualify the choice ordering only. The reviewed files use actual local Storage and scan receipts above.
      const filler = Array.from({ length: 31 }, () => ({ documentId: randomUUID(), versionId: randomUUID() }));
      localSql(databaseUrl, `begin;
        insert into public.documents(id,organization_id,property_id,document_type,title) values ${filler.map((row) =>
          `(${quote(row.documentId)},${org},${property},'management_agreement','Paging fixture agreement')`).join(",")};
        insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,
          size_bytes,sha256_hex,original_filename,upload_status) values ${filler.map((row) =>
          `(${quote(row.versionId)},${org},${quote(row.documentId)},1,'private-documents',${quote(`fixtures/${row.versionId}.pdf`)},
            'application/pdf',1,${quote(hash(Buffer.from(row.versionId)))},'tied-filename.pdf','clean')`).join(",")};
        commit;`);
      await page.reload();
      const recordForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Record reviewed agreement", exact: true }) });
      const picker = recordForm.getByRole("combobox", { name: "Signed agreement PDF", exact: true });
      await expect(picker.locator("option")).toHaveCount(26);
      await expect(picker.locator(`option[value="${original.versionId}"]`)).toHaveCount(0);
      await recordForm.getByLabel("Signed on").fill(propertyDate);
      await recordForm.getByRole("button", { name: "Load more signed agreement pdf options", exact: true }).click();
      await expect(picker.locator(`option[value="${original.versionId}"]`)).toHaveCount(1);
      await expect(recordForm.getByLabel("Signed on")).toHaveValue(propertyDate);
      await expect(picker.locator(`option[value="${sibling.versionId}"]`)).toHaveCount(0);
      await recordForm.getByRole("searchbox", { name: "Search signed agreement pdf", exact: true }).fill("synthetic-original-agreement.pdf");
      await recordForm.getByRole("button", { name: "Search signed agreement pdf options", exact: true }).click();
      await expect(picker.locator("option")).toHaveCount(2);
      await expect(picker.locator(`option[value="${original.versionId}"]`)).toHaveCount(1);
      await expect(recordForm.getByLabel("Signed on")).toHaveValue(propertyDate);
      await openReview("Record reviewed agreement", original);
      expect(statement()).toEqual(originalStatement);
      expect(postingInputs()).toEqual(baseline);
    });

    await test.step("keep the agreement read-only for scoped staff and deny the sibling property actor", async () => {
      await signIn(readerPage, predecessor.email, password, registerPath);
      await expect(readerPage.getByRole("link", { name: "Download reviewed PDF" })).toHaveAttribute("href", downloadPath(original));
      await expect(readerPage.getByRole("button", { name: "Record reviewed agreement" })).toHaveCount(0);
      await signIn(outsiderPage, successor.email, password, "/app");
      const denied = await outsiderPage.goto(registerPath);
      await expect(outsiderPage.getByRole("heading", { name: "Management agreements", exact: true })).toHaveCount(0);
      expect(denied?.status()).toBe(404);
      expect((await outsiderPage.request.get(downloadPath(original))).status()).toBe(404);
    });

    await test.step("append a replacement and withdrawal while preserving the original statement digest", async () => {
      const recordReceipt = new URL(page.url()).searchParams.get("saved");
      expect(recordReceipt).toBeTruthy();
      const focus = new URLSearchParams({ replaceReview: recordReceipt!, replaceVersionId: replacement.versionId, replaceQ: "no-matching-pdf.pdf" });
      await page.goto(`${registerPath}&${focus}`);
      const replacementForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Record replacement evidence", exact: true }) });
      await expect(replacementForm.getByRole("combobox", { name: "Signed agreement PDF", exact: true })).toHaveValue(replacement.versionId);
      const recordForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Record reviewed agreement", exact: true }) });
      await expect(recordForm.getByRole("combobox", { name: "Signed agreement PDF", exact: true })).toHaveValue("");
      await openReview("Record replacement evidence", replacement, "External parties provided a corrected copy");
      expect(postingInputs()).toEqual(baseline);
      expect(statement()).toEqual(originalStatement);
      await page.getByText("Withdraw the current review", { exact: true }).click();
      const button = page.getByRole("button", { name: "Withdraw this review", exact: true });
      await page.locator("form").filter({ has: button }).getByLabel("Reason").fill("Operator withdrew the metadata review");
      await button.click();
      await expect(page.getByText("Review 3 · withdrawn", { exact: true })).toBeVisible();
      await expect(page.getByText("Review 2 · replaced", { exact: true })).toBeVisible();
      await expect(page.getByText("Review 1 · recorded", { exact: true })).toBeVisible();
      expect(postingInputs()).toEqual(baseline);
      expect(statement()).toEqual(originalStatement);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

      const revisions = read<{ revision: number; action: string; version: string; sha: string }[]>(`select jsonb_agg(jsonb_build_object(
        'revision',revision,'action',action,'version',document_version_id,'sha',document_sha256) order by revision)
        from private.management_agreement_evidence where organization_id=${org} and owner_entity_id=${quote(ownerId)};`);
      const expected: [string, Upload][] = [["recorded", original], ["replaced", replacement], ["withdrawn", replacement]];
      expect(revisions).toEqual(expected.map(([action, file], index) => ({
        revision: index + 1, action, version: file.versionId, sha: file.sha256,
      })));
      const events = read<{ revision: number; action: string; recordId: string }[]>(`select jsonb_agg(payload order by (payload->>'revision')::integer)
        from private.outbox_events where organization_id=${org} and event_type like 'management_agreement.evidence_%';`);
      expect(events.map(({ action, revision }) => ({ action, revision }))).toEqual(revisions.map(({ action, revision }) => ({ action, revision })));
      expect(events.every((event) => Object.keys(event).sort().join(",") === "action,recordId,revision")).toBe(true);
      const withdrawalReceipt = new URL(page.url()).searchParams.get("saved");
      expect(withdrawalReceipt).toBeTruthy();
      await page.goto(`${registerPath}&before=${withdrawalReceipt}&q=legacy-history-search`);
      for (const [label, file] of [["Review 2 · replaced", replacement], ["Review 1 · recorded", original]] as const) {
        const historyRow = page.getByRole("listitem").filter({ hasText: label });
        await expect(historyRow.getByRole("link", { name: "Download reviewed PDF" })).toHaveAttribute("href", downloadPath(file));
      }
      await testInfo.attach("management-agreement-checkpoint.json", { contentType: "application/json", body: JSON.stringify({
        exactRevisions: revisions.length, verifiedDownloads: 2, ownerStatementSha256: originalStatement.sha256Hex,
        ownerNetMinor: originalStatement.netOwnerPositionMinor, postedTransactions: 1, timelineEvents: events.length,
        pagedEvidence: true, exactReplacementLink: true, historicalLinksPreserved: true,
      }) });
    });
  } finally {
    await Promise.all([operator.close(), reader.close(), outsider.close()]);
  }
});
