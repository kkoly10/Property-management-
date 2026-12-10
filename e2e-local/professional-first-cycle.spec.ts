import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { prepareProfessionalPortfolio } from "../scripts/professional-portfolio-fixture.mjs";
import { prepareProfessionalFirstCycle } from "../scripts/validate-professional-first-cycle-accounting.mjs";
import { parseCsv } from "../src/lib/imports/csv";
import { enrollLocalAuthenticator, syntheticPdf } from "./financial-fixture-auth";

const databaseUrl = process.env.CRECY_PROFESSIONAL_FIRST_CYCLE_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const origin = "http://127.0.0.1:3273";
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const json = (value: unknown) => quote(JSON.stringify(value)) + "::jsonb";
const paymentsExport = "/api/v1/payments/export";
const remittances = "/api/v1/owner-remittances";
const ownerCsv = (id: string) => `/api/v1/owner-statements/${id}/export`;
const money = (minor: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(minor / 100);

type Finalized = { statementSnapshotId: string; versionNumber: number };
type Remittance = { remittanceId: string; journalTransactionId: string; availableOwnerPayableMinor: number };
type LocalFile = {
  organizationId: string; actor: string; parentType: "organization" | "property" | "work_order"; parentId: string;
  documentType: string; title: string; filename: string; mime: string; bytes: Buffer;
};

function execute(statement: string) {
  const database = new URL(databaseUrl);
  const api = new URL(apiOrigin);
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || !database.port || database.pathname !== "/postgres"
    || api.protocol !== "http:" || api.hostname !== "127.0.0.1" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("First-cycle qualification requires its disposable loopback database and API.");
  }
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", databaseUrl, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 30_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || result.error?.message || "no response"}`);
  return result.stdout.trim();
}

function csvFile(rows: Record<string, string>[]) {
  const headers = Object.keys(rows[0]);
  const escape = (value: string) => '"' + value.replaceAll('"', '""') + '"';
  return Buffer.from([headers.map(escape).join(","), ...rows.map((row) => headers.map((key) => escape(row[key])).join(","))].join("\r\n") + "\r\n");
}

const paymentRows = (text: string) => parseCsv(text.replace(/^\uFEFF/, "")).rows;

async function signIn(page: Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.locator("#email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.goto(next);
}

test("a 150-unit first cycle reaches scoped statements, settlement, and payment exports", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(origin);
  const read = <T>(statement: string) => JSON.parse(execute(statement)) as T;
  const postgres = execute("show server_version;");
  expect(postgres).toMatch(/^17\./);
  const asUser = (actor: string, statement: string) => execute(`set role authenticated; set request.jwt.claim.sub=${quote(actor)};
    set request.jwt.claim.aal='aal2'; set request.jwt.claims=${quote(JSON.stringify({ sub: actor, aal: "aal2" }))};
    ${statement}`);
  const asService = (statement: string) => execute(`set role service_role; ${statement}`);
  const service = <T>(call: string) => JSON.parse(asService(`select to_jsonb(public.${call});`)) as T;
  const localAdmin = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 8);
  const password = `fixture-${randomUUID()}`;
  const actors: { id: string; email: string }[] = [];
  for (const name of ["admin", "assigned-manager", "owner-a", "owner-b", "owner-c"]) {
    const email = `first-cycle-${name}-${nonce}@example.invalid`;
    const result = await localAdmin.auth.admin.createUser({ email, password, email_confirm: true });
    if (result.error || !result.data.user?.email_confirmed_at) throw new Error(`Could not create synthetic identity ${name}.`);
    actors.push({ id: result.data.user.id, email });
  }

  async function storeEvidence(file: LocalFile) {
    const checksum = createHash("sha256").update(file.bytes).digest("hex");
    const grant = JSON.parse(asUser(file.actor, `select public.create_document_upload_grant(${quote(file.organizationId)},
      ${quote(file.parentType)},${quote(file.parentId)},${quote(file.documentType)},${quote(file.title)},
      ${quote(file.filename)},${quote(file.mime)},${file.bytes.length},${quote(randomUUID())});`));
    const stored = await localAdmin.storage.from("private-documents").upload(grant.storagePath, file.bytes, { contentType: file.mime, upsert: false });
    expect(stored.error).toBeNull();
    const document = service<{ documentId: string; versionId: string }>(`finalize_document(${quote(file.actor)},${quote(grant.grantId)},
      ${quote(checksum)},${quote(randomUUID())})`);
    const run = randomUUID();
    const { jobs } = service<{ jobs: { documentVersionId: string; documentScanJobId: string }[] }>(
      `claim_document_scan_jobs(1,${quote(run)})`,
    );
    expect(jobs.map((job) => job.documentVersionId)).toEqual([document.versionId]);
    service(`complete_document_scan_attempt(${quote(jobs[0].documentScanJobId)},${quote(run)},'clean',${quote(checksum)},
      'connected_fixture',${quote(randomUUID())})`);
    expect(read(`select jsonb_build_object('status',upload_status,'sha256',sha256_hex) from public.document_versions
      where id=${quote(document.versionId)} and organization_id=${quote(file.organizationId)};`)).toEqual({ status: "clean", sha256: checksum });
    return document;
  }

  const portfolio = await test.step("import the existing 150-unit fixture from actual private CSV bytes", () =>
    prepareProfessionalPortfolio({
      execute, asUser, asService, fixtureKey: nonce, authenticatedUsers: actors.map(({ id }) => id),
      async prepareImportSource({ organizationId, admin, rows }) {
        const bytes = csvFile(rows);
        expect(parseCsv(bytes.toString()).rows).toEqual(rows);
        return storeEvidence({ organizationId, actor: admin, parentType: "organization", parentId: organizationId,
          documentType: "portfolio_import", title: "Synthetic 150-unit first-cycle source", filename: "first-cycle.csv", mime: "text/csv", bytes });
      },
    }),
  );
  const { admin, manager, ownerUsers, organizationId, entity, properties, owners, fixtureDate, periodEnd, localDay } = portfolio;
  const org = quote(organizationId);
  const accountingBookId = entity.accountingBookId as string;
  const propertyId = properties[0] as string;
  const foreignPropertyId = properties[1] as string;
  const ownerId = owners[0] as string;
  expect(portfolio).toMatchObject({ openingMinor: 250000, rentMinor: 15011325, unitsPerProperty: 30, entitlementOverride: null });
  expect(properties).toHaveLength(5);
  expect(owners).toHaveLength(3);

  const contexts = await Promise.all(Array.from({ length: 5 }, () => browser.newContext({ baseURL, acceptDownloads: true })));
  const [operator, staff, ownerPage, otherOwnerPage, passwordOnlyOperator] = await Promise.all(contexts.map((context) => context.newPage()));
  const ownerPath = `/app/owner-statements/${ownerId}?propertyId=${propertyId}`;
  const reportQuery = new URLSearchParams({ organizationId, from: fixtureDate, to: localDay, accountingBookId });
  const reportPath = `${paymentsExport}?${reportQuery}`;
  const mfaPath = `/settings/security/mfa?returnTo=${encodeURIComponent("/app/payments")}`;
  let statementBeforeCorrection = "";
  try {
    await signIn(operator, actors[0].email, password, "/app/payments");
    const requiresMfa = await operator.request.get(reportPath, { maxRedirects: 0 });
    expect(requiresMfa.status()).toBe(303);
    expect(new URL(requiresMfa.headers().location, origin).searchParams.get("returnTo")).toBe(reportPath);
    async function verifyFinanceMfa(page: Page) {
      await page.goto(mfaPath);
      await enrollLocalAuthenticator(page);
      await expect(page).toHaveURL(`${origin}/app/payments`);
    }
    await verifyFinanceMfa(operator);

    const firstCycle = await test.step("record one already paid vendor expense from its ordinary maintenance detail", () =>
      prepareProfessionalFirstCycle({
        execute, asUser, asService, admin, manager, organizationId, accountingBookId,
        operatingEntityId: entity.operatingEntityId, propertyId, ownerId, ownerUser: ownerUsers[0], otherOwnerUser: ownerUsers[1],
        periodStart: fixtureDate, periodEnd, localDay,
        connected: {
          fixtureKey: nonce,
          storeRepairEvidence({ manager, organizationId, workOrderId }) {
            return storeEvidence({ organizationId, actor: manager, parentType: "work_order", parentId: workOrderId,
              documentType: "work_order_evidence", title: "Synthetic repaired fixture evidence", filename: "fixture-repair.png", mime: "image/png",
              bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/yrU47gAAAABJRU5ErkJggg==", "base64") });
          },
          async recordVendorPayment({ requestId, costDate, amountMinor, reference }) {
            await operator.goto(`/app/maintenance/${requestId}`);
            await expect(operator.getByRole("heading", { name: "Vendor payable" })).toBeVisible();
            await expect(operator.getByText(`${money(amountMinor)} · Open payable`, { exact: true })).toBeVisible();
            await operator.getByLabel("Date paid").fill(costDate);
            await operator.getByLabel("Payment method").selectOption("bank_transfer");
            await operator.getByLabel("Bank or receipt reference").fill(reference);
            await operator.getByRole("button", { name: "Record external payment" }).click();
            await expect(operator.getByText(`${reference} · ${costDate}`, { exact: true })).toBeVisible();
            await expect(operator.getByText(`${money(amountMinor)} · External payment recorded`, { exact: true })).toBeVisible();
          },
          async reverseVendorPayment({ requestId, workOrderId, settlementId, statementId, reason }) {
            const detailPath = `/app/maintenance/${requestId}`;
            await signIn(passwordOnlyOperator, actors[0].email, password, detailPath);
            await expect(passwordOnlyOperator.getByRole("heading", { name: "Vendor payable" })).toBeVisible();
            await expect(passwordOnlyOperator.getByRole("link", { name: "Verify with MFA to update the payable" }))
              .toHaveAttribute("href", `/settings/security/mfa?returnTo=${encodeURIComponent(detailPath)}`);
            await expect(passwordOnlyOperator.getByRole("button", { name: "Record correction" })).toHaveCount(0);

            await staff.goto(detailPath);
            await expect(staff.getByText("$320.00 · External payment recorded", { exact: true })).toBeVisible();
            await expect(staff.getByRole("button", { name: "Record correction" })).toHaveCount(0);
            expect(() => asUser(manager, `select public.record_work_order_vendor_settlement(${org},${quote(workOrderId)},
              ${quote(randomUUID())},null,null,null,${quote(settlementId)},${quote(reason)});`)).toThrow(/PROPERTY_SCOPE_DENIED/);

            const before = await operator.request.get(ownerCsv(statementId));
            expect(before.status()).toBe(200);
            statementBeforeCorrection = await before.text();
            expect(statementBeforeCorrection).toContain("SYNTHETIC-OWNER-TRANSFER-1");

            await operator.goto(detailPath);
            await expect(operator.locator('input[name="workOrderId"]')).toHaveValue(workOrderId);
            await expect(operator.locator('input[name="settlementId"]')).toHaveValue(settlementId);
            await operator.getByLabel("Correction reason").fill(reason);
            await operator.getByRole("button", { name: "Record correction" }).click();
            await expect(operator.getByText(`Corrected · ${reason}`, { exact: true })).toBeVisible();
            await expect(operator.getByText("$320.00 · Open payable", { exact: true })).toBeVisible();
            await expect(operator.getByText("Use this form after paying the full posted amount outside Crecy.")).toBeVisible();
            const after = await operator.request.get(ownerCsv(statementId));
            expect(after.status()).toBe(200);
            expect(await after.text()).toBe(statementBeforeCorrection);
          },
          async recordOwnerRemittance({ statementSnapshotId, amountMinor, paidOn, externalReference }) {
            const evidence = await storeEvidence({ organizationId, actor: admin, parentType: "property", parentId: propertyId,
              documentType: "owner_remittance_evidence", title: "Synthetic owner receipt", filename: "first-cycle-owner-receipt.pdf",
              mime: "application/pdf", bytes: syntheticPdf("first cycle owner receipt") });
            await operator.goto(ownerPath);
            await operator.getByLabel("Amount (USD)", { exact: true }).fill((amountMinor / 100).toFixed(2));
            await operator.getByLabel("Paid date").fill(paidOn);
            await operator.getByLabel("External reference").fill(externalReference);
            await operator.getByLabel("Payment evidence", { exact: true }).selectOption(evidence.documentId);
            const sent = operator.waitForResponse((response) => new URL(response.url()).pathname === remittances && response.request().method() === "POST");
            await operator.getByRole("button", { name: "Record funds paid outside Crecy" }).click();
            const response = await sent;
            expect(response.status()).toBe(201);
            const body = response.request().postDataJSON();
            expect(body).toEqual({ organizationId, ownerEntityId: ownerId, propertyId, statementSnapshotId,
              amountMinor, paidOn, externalReference, evidenceDocumentId: evidence.documentId, currencyCode: "USD" });
            const receipt = await response.json() as Remittance;
            const replay = await operator.request.post(remittances, { data: body,
              headers: { "idempotency-key": response.request().headers()["idempotency-key"] } });
            expect(replay.status()).toBe(201);
            expect(await replay.json()).toEqual(receipt);
            await expect(operator.getByText("External remittance recorded", { exact: true })).toBeVisible();
            return receipt;
          },
        },
      }),
    );

    const controlCharge = read<{ id: string; tenancy_id: string }>(`select to_jsonb(c) from public.charges c
      join public.tenancies t on t.organization_id=c.organization_id and t.id=c.tenancy_id
      where c.organization_id=${org} and t.property_id=${quote(foreignPropertyId)} and c.charge_type='rent' order by c.id limit 1;`);
    const controlMinor = 2000;
    const controlEvidence = await storeEvidence({ organizationId, actor: admin, parentType: "property", parentId: foreignPropertyId,
      documentType: "payment_evidence", title: "Synthetic off-property check receipt", filename: "first-cycle-control-check.pdf",
      mime: "application/pdf", bytes: syntheticPdf("off-property manual check") });
    const controlPayment = JSON.parse(asUser(admin, `select public.record_manual_payment(${org},${quote(controlCharge.tenancy_id)},
      'check',${controlMinor},'USD',now(),'Synthetic confirmed off-property control',${quote(controlEvidence.documentId)},
      ${json([{ chargeId: controlCharge.id, amountMinor: controlMinor }])},'SYNTHETIC-FIRST-CYCLE-CONTROL',${quote(randomUUID())});`));

    await test.step("download exact resident payments and preserve separation between book and property scope", async () => {
      await operator.goto("/app/payments");
      const settlement = operator.getByRole("region", { name: "Settlement reconciliation" });
      await expect(settlement.getByText("1 of 1 items matched")).toBeVisible();
      for (const amount of ["$1,000.01", "$12.50", "$987.51"]) await expect(settlement.getByText(amount, { exact: true })).toBeVisible();

      await operator.getByText("Export payments", { exact: true }).click();
      await operator.locator("#payment-export-from").fill(fixtureDate);
      await operator.locator("#payment-export-to").fill(localDay);
      await operator.locator("#payment-export-book").selectOption(accountingBookId);
      const downloading = operator.waitForEvent("download");
      await operator.getByRole("button", { name: "Download CSV", exact: true }).click();
      const file = await downloading;
      const exportRows = paymentRows(await readFile(await file.path(), "utf8"));
      expect(exportRows).toHaveLength(2);
      const visible = exportRows.find((row) => row.payment_id === firstCycle.paymentId);
      const control = exportRows.find((row) => row.payment_id === controlPayment.paymentId);
      expect(visible).toMatchObject({ property_id: propertyId, accounting_book_id: accountingBookId, payment_source: "provider",
        status: "succeeded", reconciliation_status: "reconciled", amount_minor: "100001", allocated_minor: "100001", currency_code: "USD" });
      expect(control).toMatchObject({ property_id: foreignPropertyId, amount_minor: String(controlMinor) });
      expect(JSON.stringify(exportRows)).not.toContain("acct_ProfessionalFirstCycle");

      await signIn(staff, actors[1].email, password, "/app/payments");
      await verifyFinanceMfa(staff);
      const filtered = await staff.request.get(reportPath);
      expect(filtered.status()).toBe(200);
      expect(paymentRows(await filtered.text())).toEqual([visible]);
      const forbidden = await staff.request.get(`${reportPath}&propertyId=${foreignPropertyId}`);
      expect(forbidden.status()).toBe(403);
    });

    const statements = await test.step("finalize the same accounting period for the five exact owner properties", async () => {
      const result: Finalized[] = [];
      for (const [index, site] of properties.entries()) {
        const params = [organizationId, accountingBookId, owners[index % owners.length], site, fixtureDate, periodEnd].map(quote).join(",");
        const draft = JSON.parse(asUser(admin, `select public.get_owner_statement_draft(${params});`));
        if (index === 0) {
          expect(draft).toMatchObject({ incomeMinor: 3000465, expenseMinor: 32000, managementFeeMinor: 0, netOwnerPositionMinor: 2968465 });
          await operator.goto(ownerPath);
          await operator.getByLabel("Period start").fill(fixtureDate);
          await operator.getByLabel("Period end").fill(periodEnd);
          await operator.getByRole("button", { name: "Recalculate" }).click();
          await expect(operator.getByText(`SHA-256 ${draft.sha256Hex}`, { exact: true })).toBeVisible();
          const finalized = operator.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/owner-statements/finalize");
          await operator.getByRole("button", { name: "Finalize immutable snapshot" }).click();
          const response = await finalized;
          expect(response.status()).toBe(201);
          result.push(await response.json());
        } else {
          result.push(JSON.parse(asUser(admin, `select public.finalize_owner_statement(${params},${quote(draft.sha256Hex)},
            ${quote(`benchmark-connected-statement-${index}`)});`)));
        }
      }
      expect(result.map(({ versionNumber }) => versionNumber)).toEqual([1, 1, 1, 1, 1]);
      return result;
    });

    const target = statements[0];
    const snapshot = () => execute(`select to_jsonb(s) from reporting.owner_statement_snapshots s
      where s.organization_id=${org} and s.id=${quote(target.statementSnapshotId)};`);
    const originalSnapshot = snapshot();
    const parsedSnapshot = JSON.parse(originalSnapshot);
    const accounting = await test.step("record a scoped owner receipt and keep the exact statement through the vendor correction", async () => {
      const receipt = await firstCycle.recordExternalRemittance(target);
      expect(receipt).toMatchObject({ providerPaymentMinor: 100001, providerFeeMinor: 1250, providerPayoutMinor: 98751,
        vendorExpenseMinor: 32000, ownerStatementExpenseMinor: 32000, ownerRemittanceMinor: 40000,
        ownerPayableRemainingMinor: 2928465, vendorPayableRemainingMinor: 0, operatingCashClearingMinor: 26751, providerCalls: 0 });
      expect(snapshot()).toBe(originalSnapshot);
      await operator.goto(`/app/maintenance/${firstCycle.requestId}`);
      await expect(operator.getByText(/Corrected .* External vendor payment receipt was voided/)).toBeVisible();
      await expect(operator.getByText(/SYNTHETIC-VENDOR-TRANSFER-REPLACEMENT/)).toBeVisible();
      return receipt;
    });

    await test.step("owner views and CSV match their own immutable statement and current payable", async () => {
      await signIn(ownerPage, actors[2].email, password, "/owner");
      await signIn(otherOwnerPage, actors[3].email, password, "/owner");
      const recent = ownerPage.getByRole("region", { name: "Recent statements" });
      await expect(recent.locator(`a[href="/owner/statements/${target.statementSnapshotId}"]`).filter({ visible: true }).first()).toBeVisible();
      expect((await ownerPage.request.get(ownerCsv(statements[3].statementSnapshotId))).status()).toBe(200);
      expect((await ownerPage.request.get(ownerCsv(statements[1].statementSnapshotId))).status()).toBe(404);
      expect((await otherOwnerPage.request.get(ownerCsv(target.statementSnapshotId))).status()).toBe(404);
      expect((await otherOwnerPage.request.get(ownerCsv(statements[1].statementSnapshotId))).status()).toBe(200);
      await ownerPage.goto(`/owner/statements/${target.statementSnapshotId}`);
      await expect(ownerPage.getByRole("link", { name: "Download CSV" })).toHaveAttribute("href", ownerCsv(target.statementSnapshotId));
      const operatorCsv = await operator.request.get(ownerCsv(target.statementSnapshotId));
      const portalCsv = await ownerPage.request.get(ownerCsv(target.statementSnapshotId));
      expect([operatorCsv.status(), portalCsv.status()]).toEqual([200, 200]);
      const csv = await portalCsv.text();
      expect(await operatorCsv.text()).toBe(csv);
      expect(csv).toBe(statementBeforeCorrection);
      for (const expected of [
        `Integrity SHA-256,${parsedSnapshot.sha256_hex}`, "Net owner position,29684.65", "Total expenses,320.00",
        "Total management fees,0.00", "Current owner payable,29284.65", "SYNTHETIC-OWNER-TRANSFER-1",
      ]) expect(csv).toContain(expected);
      expect(csv).not.toContain("SYNTHETIC-FIRST-CYCLE-CONTROL");
    });

    const readback = read(`select jsonb_build_object(
      'units',(select count(*) from public.units where organization_id=${org}),
      'statements',(select count(*) from reporting.owner_statement_snapshots where organization_id=${org}),
      'statementRentMinor',(select sum(income_minor) from reporting.owner_statement_snapshots where organization_id=${org}),
      'remittances',(select count(*) from public.owner_remittance_records where organization_id=${org}),
      'receivableMinor',(select sum(e.debit_minor-e.credit_minor) from public.journal_entries e join public.ledger_accounts a
        on a.id=e.ledger_account_id and a.accounting_book_id=e.accounting_book_id and a.organization_id=e.organization_id
        where e.organization_id=${org} and e.accounting_book_id=${quote(accountingBookId)} and a.account_code='1100'),
      'unbalanced',(select count(*) from (select accounting_book_id,journal_transaction_id from public.journal_entries
        where organization_id=${org} group by accounting_book_id,journal_transaction_id having sum(debit_minor-credit_minor)<>0) q),
      'notificationDeliveries',(select count(*) from private.notification_deliveries d
        join private.notification_jobs j on j.id=d.notification_job_id where j.organization_id=${org}));`);
    expect(readback).toEqual({ units: 150, statements: 5, statementRentMinor: 15011325, remittances: 1,
      receivableMinor: portfolio.openingMinor + portfolio.rentMinor - accounting.providerPaymentMinor - controlMinor, unbalanced: 0, notificationDeliveries: 0 });
    await testInfo.attach("professional-first-cycle-proof.json", { contentType: "application/json", body: JSON.stringify({
      postgres, readback, accounting, openingMinor: portfolio.openingMinor, exactStatementSha256: parsedSnapshot.sha256_hex,
    }) });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
