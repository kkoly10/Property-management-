import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

test("restricted billing preserves an exact vendor correction and an existing owner statement", async ({ browser, baseURL }, testInfo) => {
  const fixture = await prepareLocalMaintenance();
  const { admin, predecessor, successor, password, owners, org, property, primaryProperty, book, episode, today,
    periodStart, periodEnd, createOrder, transition, read, command, actor, sql } = fixture;
  const vendorMinor = 32000;
  const ownerMinor = 7525;
  const order = createOrder(predecessor, "prior external vendor receipt", vendorMinor);
  const workOrder = quote(order.workOrderId);
  transition(predecessor, order.workOrderId, 1, "accept");
  transition(predecessor, order.workOrderId, 2, "schedule");
  transition(predecessor, order.workOrderId, 3, "start");
  expect(transition(predecessor, order.workOrderId, 4, "complete", String(vendorMinor)).status).toBe("awaiting_approval");
  let completed;
  for (const owner of owners) {
    const approval = read<{ id: string; version: number }>(`select jsonb_build_object('id',id,'version',version)
      from public.owner_approval_requests where organization_id=${org} and work_order_id=${workOrder}
        and owner_entity_id=${quote(owner.ownerEntityId)} and status='pending';`);
    completed = command(owner.who, `respond_to_owner_approval(${quote(approval.id)},'approved','Reviewed fixture invoice',
      ${approval.version},${quote(randomUUID())})`);
  }
  expect(completed.workOrderStatus).toBe("completed");
  transition(predecessor, order.workOrderId, completed.workOrderVersion, "close");
  const cost = command(admin, `record_work_order_cost(${org},${workOrder},${vendorMinor},'USD',
    'Synthetic retained vendor invoice',${quote(randomUUID())})`);
  const payable = command(admin, `get_work_order_vendor_settlement(${org},${workOrder})`);
  const originalReference = "SYNTHETIC-VENDOR-CHECK-ORIGINAL";
  const settlementId = actor(admin, `select public.record_work_order_vendor_settlement(${org},${workOrder},
    ${quote(randomUUID())},${quote(payable.costDate)},'check',${quote(originalReference)});`);

  const rent = read<{ generatedCount: number }>(`set role service_role; select public.generate_recurring_charges(
    ${quote(today)},array[${quote(episode.chargeScheduleId)}]::uuid[],${quote(randomUUID())});`);
  expect(rent.generatedCount).toBe(1);
  const ownerEntityId = owners[0].ownerEntityId;
  const statementArgs = [org, book, quote(ownerEntityId), property, quote(periodStart), quote(periodEnd)].join(",");
  const draft = command(admin, `get_owner_statement_draft(${statementArgs})`);
  const { statementSnapshotId } = command(admin, `finalize_owner_statement(${statementArgs},${quote(draft.sha256Hex)},${quote(randomUUID())})`);
  expect(draft).toMatchObject({ incomeMinor: 55000, expenseMinor: 16000, netOwnerPositionMinor: 39000 });

  // The statement and correction consume metadata only. The synthetic receipt models funds already paid outside the app.
  const evidence = quote(randomUUID());
  sql(`insert into public.documents(id,organization_id,property_id,document_type,title,created_by)
    values(${evidence},${org},${property},'owner_remittance_evidence','Synthetic prior owner receipt',${quote(admin.id)});
    insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
      sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${evidence},1,'private-documents',
      ${quote(`fixtures/${randomUUID()}/owner-receipt.pdf`)},'application/pdf',128,${quote("a".repeat(64))},'owner-receipt.pdf',${quote(admin.id)},'clean');`);
  const ownerReference = "SYNTHETIC-PRIOR-OWNER-RECEIPT";
  const remittance = command(admin, `record_owner_remittance(${org},${quote(ownerEntityId)},${property},${quote(statementSnapshotId)},
    ${ownerMinor},'USD',${quote(today)},${quote(ownerReference)},${evidence},${quote(randomUUID())})`);
  expect(remittance.availableOwnerPayableMinor).toBe(31475);

  const settlement = () => read<{ settlement_transaction_id: string; reversal_transaction_id: string | null; reversal_reason: string | null }>(
    `select to_jsonb(s) from private.vendor_payable_settlements s where s.organization_id=${org} and s.id=${quote(settlementId)};`);
  const original = settlement();
  const oldJournals = [original.settlement_transaction_id, cost.journalTransactionId, remittance.journalTransactionId].map(quote).join(",");
  const frozenRecords = () => read(`select jsonb_build_object(
    'statement',(select to_jsonb(s) from reporting.owner_statement_snapshots s where s.organization_id=${org} and s.id=${quote(statementSnapshotId)}),
    'remittance',(select to_jsonb(r) from public.owner_remittance_records r where r.organization_id=${org} and r.id=${quote(remittance.remittanceId)}),
    'journals',(select jsonb_agg(to_jsonb(j) order by id) from public.journal_transactions j where j.organization_id=${org} and id in (${oldJournals})),
    'entries',(select jsonb_agg(to_jsonb(e) order by id) from public.journal_entries e where e.organization_id=${org} and journal_transaction_id in (${oldJournals})));`);
  const originalRecords = frozenRecords();
  const plan = (status: "active" | "restricted") => read<string>(`update public.organization_subscriptions set status=${quote(status)}
    where organization_id=${org} and plan_code='pro' returning to_json(status);`);
  const detailPath = `/app/maintenance/${order.requestId}`;
  const ownerPath = `/app/owner-statements/${ownerEntityId}?propertyId=${primaryProperty}`;
  const exportPath = `/api/v1/owner-statements/${statementSnapshotId}/export`;
  const draftPath = "/api/v1/owner-statements/draft";
  const finalizePath = "/api/v1/owner-statements/finalize";
  const statementInput = { organizationId: org.slice(1, -1), accountingBookId: book.slice(1, -1), ownerEntityId,
    propertyId: primaryProperty, periodStart, periodEnd };
  const finalization = { data: { ...statementInput, expectedCalculationHash: draft.sha256Hex },
    headers: { "idempotency-key": randomUUID() } };
  const reason = "External check was voided before it cleared.";
  const contexts = await Promise.all(Array.from({ length: 3 }, () => browser.newContext({ baseURL })));
  const [operator, reviewer, outside] = await Promise.all(contexts.map((context) => context.newPage()));
  try {
    await signIn(operator, admin.email, password, detailPath);
    const exported = await operator.request.get(exportPath);
    expect(exported.status()).toBe(200);
    const csv = await exported.text();
    expect(csv).toContain(ownerReference);
    expect(csv).toContain("Current owner payable,314.75");

    await test.step("retain scoped receipt and statement access when the local plan is restricted", async () => {
      expect(plan("restricted")).toBe("restricted");
      await operator.goto(ownerPath);
      await expect(operator.getByRole("heading", { name: "Owner settlement", exact: true })).toBeVisible();
      await expect(operator.getByRole("button", { name: "Recalculate", exact: true })).toHaveCount(0);
      const preview = await operator.request.post(draftPath, { data: statementInput });
      expect(preview.status()).toBe(200);
      expect(await preview.json()).toMatchObject({ sha256Hex: draft.sha256Hex });
      const denied = await operator.request.post(finalizePath, finalization);
      expect(denied.status()).toBe(403);
      expect(await denied.json()).toEqual({ error: "Owner statements require an active Growth or Pro plan." });
      expect(() => command(admin, `create_unit(${org},${property},null,'Restricted control','Apartment',1,1,700,${quote(randomUUID())})`))
        .toThrow(/PLAN_UNAVAILABLE/);
      const retained = await operator.request.get(exportPath);
      expect(retained.status()).toBe(200);
      expect(await retained.text()).toBe(csv);

      await signIn(reviewer, predecessor.email, password, detailPath);
      await expect(reviewer.getByText(originalReference, { exact: false })).toBeVisible();
      await expect(reviewer.getByRole("button", { name: "Record correction" })).toHaveCount(0);
      await signIn(outside, successor.email, password, "/app/maintenance");
      expect((await outside.goto(detailPath))?.status()).toBe(404);
      await expect(outside.getByText(originalReference, { exact: false })).toHaveCount(0);
    });

    await test.step("verify MFA and correct only the earlier external vendor receipt", async () => {
      await operator.goto(detailPath);
      await expect(operator.getByText(originalReference, { exact: false })).toBeVisible();
      await expect(operator.getByRole("button", { name: "Record correction" })).toHaveCount(0);
      await operator.getByRole("link", { name: "Verify with MFA to update the payable" }).click();
      await enrollLocalAuthenticator(operator);
      await expect(operator).toHaveURL(new URL(detailPath, baseURL).href);
      await expect(operator.locator('input[name="settlementId"]')).toHaveValue(settlementId);
      await operator.getByLabel("Correction reason").fill(reason);
      await operator.getByRole("button", { name: "Record correction" }).click();
      await expect(operator.getByText(`Corrected · ${reason}`, { exact: true })).toBeVisible();
      await expect(operator.getByText("$320.00 · Open payable", { exact: true })).toBeVisible();
      expect(read(`select to_json(status) from public.organization_subscriptions where organization_id=${org};`)).toBe("restricted");
      const correction = settlement();
      expect(correction).toMatchObject({ settlement_transaction_id: original.settlement_transaction_id, reversal_reason: reason });
      const reversal = read(`select jsonb_build_object('original',j.reversal_of_transaction_id,'book',j.accounting_book_id,
        'lines',(select jsonb_agg(jsonb_build_array(a.account_code,e.debit_minor,e.credit_minor,e.property_id) order by a.account_code)
          from public.journal_entries e join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
          where e.journal_transaction_id=j.id and e.organization_id=j.organization_id)) from public.journal_transactions j
        where j.organization_id=${org} and j.id=${quote(correction.reversal_transaction_id)};`);
      expect(reversal).toEqual({ original: original.settlement_transaction_id, book: statementInput.accountingBookId,
        lines: [["1040", vendorMinor, 0, primaryProperty], ["2000", 0, vendorMinor, primaryProperty]] });
      expect(frozenRecords()).toEqual(originalRecords);
      const retained = await operator.request.get(exportPath);
      expect(retained.status()).toBe(200);
      expect(await retained.text()).toBe(csv);
    });

    expect(plan("active")).toBe("active");
    const recovered = await operator.request.post(finalizePath, finalization);
    expect(recovered.status()).toBe(409);
    expect(await recovered.json()).toEqual({ error: "This exact calculation is already finalized." });
    await operator.getByLabel("Date paid").fill(payable.costDate);
    await operator.getByLabel("Payment method").selectOption("check");
    await operator.getByLabel("Bank or receipt reference").fill("SYNTHETIC-VENDOR-CHECK-REPLACEMENT");
    await operator.getByRole("button", { name: "Record external payment" }).click();
    await expect(operator.getByText("$320.00 · External payment recorded", { exact: true })).toBeVisible();
    await expect(operator.getByText("SYNTHETIC-VENDOR-CHECK-REPLACEMENT", { exact: false })).toBeVisible();
    expect(frozenRecords()).toEqual(originalRecords);
    const finalExport = await operator.request.get(exportPath);
    expect(finalExport.status()).toBe(200);
    expect(await finalExport.text()).toBe(csv);
    await test.step("recover the original corrected receipt from scoped vendor payment history", async () => {
      const historyPath = `${detailPath}/vendor-settlements`;
      const originalPath = `${historyPath}?receipt=${settlementId}`;
      await operator.getByRole("link", { name: "Vendor payment history", exact: true }).click();
      await expect(operator.getByRole("heading", { name: "Vendor payment history", exact: true })).toBeVisible();
      const records = operator.getByRole("list", { name: "Recorded vendor payments" });
      await expect(records.getByRole("link", { name: "SYNTHETIC-VENDOR-CHECK-REPLACEMENT", exact: true })).toBeVisible();
      const old = records.getByRole("link", { name: originalReference, exact: true });
      await expect(old).toHaveAttribute("href", originalPath);
      await old.click();
      await expect(operator.getByRole("heading", { name: "Vendor payment receipt", exact: true })).toBeVisible();
      await expect(operator.getByText(reason, { exact: true })).toBeVisible();
      await expect(operator.getByText(payable.costDate, { exact: true })).toHaveAttribute("datetime", payable.costDate);
      await expect(operator.getByText("Recorded as paid outside Crecy", { exact: true })).toBeVisible();
      await expect(operator.getByRole("button", { name: "Record correction" })).toHaveCount(0);

      await reviewer.goto(originalPath);
      await expect(reviewer.getByText(originalReference, { exact: true })).toBeVisible();
      await expect(reviewer.getByRole("button", { name: "Record correction" })).toHaveCount(0);
      const denied = await outside.request.get(originalPath);
      expect(denied.status()).toBe(404);
      expect(await denied.text()).not.toContain(originalReference);
      expect(frozenRecords()).toEqual(originalRecords);
    });
    const usage = read(`select jsonb_build_object(
      'units',(select count(*) from public.units where organization_id=${org}),
      'residentPayments',(select count(*) from public.payments where organization_id=${org}),
      'attempts',(select count(*) from public.payment_attempts where organization_id=${org}),
      'providerConnections',(select count(*) from public.provider_connections where organization_id=${org}),
      'unbalanced',(select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
        group by journal_transaction_id having sum(debit_minor-credit_minor)<>0) q));`);
    expect(usage).toEqual({ units: 1, residentPayments: 0, attempts: 0, providerConnections: 0, unbalanced: 0 });
    const report = testInfo.outputPath("restricted-vendor-correction-evidence.json");
    await writeFile(report, JSON.stringify({
      transitions: ["active", "restricted", "active"], vendorCorrectionMinor: vendorMinor, oldOwnerRemittanceMinor: ownerMinor,
      ownerPayableMinor: 31475, exactStatementSha256: draft.sha256Hex, statementCsvPreserved: true,
      correctedReceiptRecovered: true, neighboringPropertyDenied: true, usage,
    }, null, 2) + "\n");
    await testInfo.attach("restricted vendor correction evidence", { path: report, contentType: "application/json" });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
