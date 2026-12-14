import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Request, type Route } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

async function vendorSettlementSubmission(request: Request) {
  const action = request.headers()["next-action"];
  const contentType = request.headers()["content-type"];
  const body = request.postDataBuffer();
  if (!action || !contentType?.startsWith("multipart/form-data;") || !body) {
    throw new Error("Vendor settlement did not submit its reviewed form.");
  }
  const form = await new Response(new Uint8Array(body), { headers: { "content-type": contentType } }).formData();
  const fields = Array.from(form.entries(), ([name, value]) => {
    if (typeof value !== "string") throw new Error("Vendor settlement unexpectedly submitted a file.");
    return [name, value];
  });
  return { action, fields };
}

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

  const settlement = () => read<{ settlement_transaction_id: string; reversal_transaction_id: string | null; reversal_reason: string | null;
    reversal_operation_id: string | null; reversal_actor_user_id: string | null }>(
    `select to_jsonb(s) from private.vendor_payable_settlements s where s.organization_id=${org} and s.id=${quote(settlementId)};`);
  const original = settlement();
  const oldJournals = [original.settlement_transaction_id, cost.journalTransactionId, remittance.journalTransactionId].map(quote).join(",");
  const frozenRecords = () => read(`select jsonb_build_object(
    'statement',(select to_jsonb(s) from reporting.owner_statement_snapshots s where s.organization_id=${org} and s.id=${quote(statementSnapshotId)}),
    'remittance',(select to_jsonb(r) from public.owner_remittance_records r where r.organization_id=${org} and r.id=${quote(remittance.remittanceId)}),
    'journals',(select jsonb_agg(to_jsonb(j) order by id) from public.journal_transactions j where j.organization_id=${org} and id in (${oldJournals})),
    'entries',(select jsonb_agg(to_jsonb(e) order by id) from public.journal_entries e where e.organization_id=${org} and journal_transaction_id in (${oldJournals})));`);
  const originalRecords = frozenRecords();
  const closureReadFootprint = () => read<string>(`select to_json(encode(sha256(convert_to(jsonb_build_object(
    'closureActions',(select jsonb_agg(to_jsonb(r) order by id) from private.organization_closure_actions r where organization_id=${org}),
    'vendorSettlements',(select jsonb_agg(to_jsonb(r) order by id) from private.vendor_payable_settlements r where organization_id=${org}),
    'journalTransactions',(select jsonb_agg(to_jsonb(r) order by id) from public.journal_transactions r where organization_id=${org}),
    'journalEntries',(select jsonb_agg(to_jsonb(r) order by id) from public.journal_entries r where organization_id=${org}),
    'audit',(select jsonb_agg(to_jsonb(r) order by id) from audit.audit_events r where organization_id=${org}),
    'outbox',(select jsonb_agg(to_jsonb(r) order by id) from private.outbox_events r where organization_id=${org}),
    'idempotency',(select jsonb_agg(to_jsonb(r) order by id) from private.idempotency_records r where organization_id=${org})
    )::text,'UTF8')),'hex'));`);
  function unchangedClosureRead(before: string) {
    const after = closureReadFootprint();
    expect(after).toBe(before);
    return { before, after };
  }
  const plan = (status: "active" | "restricted") => read<string>(`update public.organization_subscriptions set status=${quote(status)}
    where organization_id=${org} and plan_code='pro' returning to_json(status);`);
  const detailPath = `/app/maintenance/${order.requestId}`;
  const closurePath = "/settings/organization-closure";
  const vendorPayablesPath = `${closurePath}/vendor-payables`;
  const vendorBlockerTitle = "Vendor costs awaiting settlement";
  const vendorControl = `#vendor-payable-${order.workOrderId}`;
  const canonicalVendorControl = `${detailPath}${vendorControl}`;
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
  const repairControl = operator.locator(vendorControl);
  async function expectClosureVendorPayables(count: 0 | 1) {
    await operator.goto(closurePath);
    const countRow = operator.locator("dt").filter({ hasText: /^Vendor costs awaiting settlement$/ }).locator("..");
    await expect(countRow.locator("dd")).toHaveText(String(count));
    const blockerLink = countRow.getByRole("link", { name: vendorBlockerTitle, exact: true });
    if (count === 1) {
      await expect(blockerLink).toHaveAttribute("href", vendorPayablesPath);
      await blockerLink.click();
    } else {
      await expect(blockerLink).toHaveCount(0);
      await operator.goto(vendorPayablesPath);
    }
    await expect(operator).toHaveURL(new URL(vendorPayablesPath, baseURL).href);
    await expect(operator.getByRole("heading", { name: vendorBlockerTitle, exact: true })).toBeVisible();
    if (count === 1) {
      await expect(operator.getByText("Showing 1 of 1 unsettled vendor payables", { exact: true })).toBeVisible();
    } else {
      await expect(operator.getByText("No unsettled vendor payables to review.", { exact: true })).toBeVisible();
      await expect(operator.getByRole("link", { name: "Review vendor payable", exact: true })).toHaveCount(0);
    }
  }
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

    const ownerAal1 = await test.step("require owner MFA before showing the closure vendor register", async () => {
      const before = closureReadFootprint();
      await operator.goto(vendorPayablesPath);
      await expect(operator.getByText("Verify your authenticator", { exact: true })).toBeVisible();
      await expect(operator.getByRole("link", { name: "Continue to security check", exact: true })).toBeVisible();
      await expect(operator.getByRole("link", { name: "Review vendor payable", exact: true })).toHaveCount(0);
      return unchangedClosureRead(before);
    });

    const originalPayable = await test.step("verify MFA and correct only the earlier external vendor receipt", async () => {
      await operator.goto(detailPath);
      await expect(operator.getByText(originalReference, { exact: false })).toBeVisible();
      await expect(operator.getByRole("button", { name: "Record correction" })).toHaveCount(0);
      await operator.getByRole("link", { name: "Verify with MFA to update the payable" }).click();
      await enrollLocalAuthenticator(operator);
      await expect(operator).toHaveURL(new URL(detailPath, baseURL).href);

      const before = closureReadFootprint();
      await expectClosureVendorPayables(0);
      await operator.goto(detailPath);
      const footprint = unchangedClosureRead(before);

      await expect(operator.locator('input[name="settlementId"]')).toHaveValue(settlementId);
      await operator.getByLabel("Correction reason").fill(reason);
      const actionUrl = (url: URL) => url.origin === baseURL && url.pathname === detailPath;
      const isCorrection = (request: Request) => request.method() === "POST"
        && Boolean(request.headers()["next-action"]) && actionUrl(new URL(request.url()));
      let submitted: Awaited<ReturnType<typeof vendorSettlementSubmission>> | undefined;
      let booked: ReturnType<typeof settlement> | undefined;
      const dropCommitted = async (route: Route) => {
        if (submitted || !isCorrection(route.request())) return route.fallback();
        try {
          submitted = await vendorSettlementSubmission(route.request());
          const upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
          expect(upstream.status()).toBe(200);
          booked = settlement();
          expect(booked).toMatchObject({ reversal_transaction_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
            reversal_operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/), reversal_actor_user_id: admin.id, reversal_reason: reason });
          expect(submitted.fields.map(([, value]) => value)).toEqual(expect.arrayContaining([
            org.slice(1, -1), admin.id, order.workOrderId, order.requestId, "reverse", settlementId, reason, booked.reversal_operation_id,
          ]));
        } finally {
          await route.abort("connectionreset");
        }
      };
      const correct = repairControl.getByRole("button", { name: "Record correction", exact: true });
      const retry = repairControl.getByRole("button", { name: "Retry same vendor settlement", exact: true });
      const receiptPath = `${detailPath}/vendor-settlements?receipt=${settlementId}`;
      await operator.route(actionUrl, dropCommitted);
      try {
        await correct.click();
        await expect(repairControl.getByRole("alert")).toHaveText("The vendor settlement outcome could not be confirmed.");
        await expect(correct).toBeDisabled();
        await expect(retry).toBeFocused();
        await expect(repairControl.getByRole("link", { name: "Check vendor payment records (opens in a new tab)" })).toHaveAttribute("href", receiptPath);
      } finally {
        await operator.unroute(actionUrl, dropCommitted);
      }
      if (!submitted || !booked?.reversal_transaction_id || !booked.reversal_operation_id) {
        throw new Error("The exact vendor correction did not commit before its confirmation was interrupted.");
      }
      const beforeReplay = closureReadFootprint();
      const historical = await operator.request.get(receiptPath);
      expect(historical.status()).toBe(200);
      expect(await historical.text()).toContain(originalReference);
      const replaying = operator.waitForResponse((response) => isCorrection(response.request()));
      await retry.click();
      const replay = await replaying;
      expect(replay.status()).toBe(200);
      expect(await vendorSettlementSubmission(replay.request())).toEqual(submitted);
      await expect(repairControl.getByRole("link", { name: "View vendor payment receipt" })).toHaveAttribute("href", receiptPath);
      expect(settlement()).toEqual(booked);
      expect(closureReadFootprint()).toBe(beforeReplay);
      const operation = quote(booked.reversal_operation_id);
      const correctionEffects = read(`select jsonb_build_object(
        'journals',(select count(*) from public.journal_transactions where organization_id=${org} and source_id=${quote(settlementId)}
          and transaction_type='vendor_payable_settlement_reversal' and correlation_id=${operation}),
        'audit',(select count(*) from audit.audit_events where organization_id=${org} and resource_id=${workOrder}
          and action_code='vendor_payable.settlement_reversed' and correlation_id=${operation}),
        'outbox',(select count(*) from private.outbox_events where organization_id=${org} and aggregate_id=${workOrder}
          and event_type='vendor_payable.settlement_reversed' and correlation_id=${operation}));`);
      expect(correctionEffects).toEqual({ journals: 1, audit: 1, outbox: 1 });
      await expect(operator.getByText(`Corrected · ${reason}`, { exact: true })).toBeVisible();
      await expect(operator.getByText("$320.00 · Open payable", { exact: true })).toBeVisible();
      await testInfo.attach("vendor-settlement-recovery", { contentType: "application/json", body: JSON.stringify({
        workOrderId: order.workOrderId, settlementId, operationId: booked.reversal_operation_id,
        originalJournalId: original.settlement_transaction_id, reversalJournalId: booked.reversal_transaction_id,
        exactRetry: true, originalReceiptLink: true, postCommitResponseInterrupted: true, correctionEffects,
      }) });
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
      return footprint;
    });

    const reopenedPayable = await test.step("open the exact reopened repair from the owner closure blocker", async () => {
      const before = closureReadFootprint();
      await expectClosureVendorPayables(1);
      const repairLink = operator.getByRole("link", { name: "Review vendor payable", exact: true });
      await expect(repairLink).toHaveCount(1);
      await expect(repairLink).toHaveAttribute("href", canonicalVendorControl);
      await expect(operator.getByText(originalReference, { exact: false })).toHaveCount(0);
      await expect(operator.getByText(reason, { exact: false })).toHaveCount(0);

      await reviewer.goto(vendorPayablesPath);
      await expect(reviewer.getByText("Workspace ownership required", { exact: true })).toBeVisible();
      await expect(reviewer.getByRole("link", { name: "Review vendor payable", exact: true })).toHaveCount(0);

      await repairLink.click();
      await expect(operator).toHaveURL(new URL(canonicalVendorControl, baseURL).href);
      await expect(repairControl.getByText("$320.00 · Open payable", { exact: true })).toBeVisible();
      await expect(repairControl.getByRole("button", { name: "Record external payment", exact: true })).toBeVisible();
      return unchangedClosureRead(before);
    });

    expect(plan("active")).toBe("active");
    const recovered = await operator.request.post(finalizePath, finalization);
    expect(recovered.status()).toBe(409);
    expect(await recovered.json()).toEqual({ error: "This exact calculation is already finalized." });
    await repairControl.getByLabel("Date paid").fill(payable.costDate);
    await repairControl.getByLabel("Payment method").selectOption("check");
    await repairControl.getByLabel("Bank or receipt reference").fill("SYNTHETIC-VENDOR-CHECK-REPLACEMENT");
    await repairControl.getByRole("button", { name: "Record external payment", exact: true }).click();
    await expect(operator.getByText("$320.00 · External payment recorded", { exact: true })).toBeVisible();
    await expect(operator.getByText("SYNTHETIC-VENDOR-CHECK-REPLACEMENT", { exact: false })).toBeVisible();
    expect(frozenRecords()).toEqual(originalRecords);
    const finalExport = await operator.request.get(exportPath);
    expect(finalExport.status()).toBe(200);
    expect(await finalExport.text()).toBe(csv);
    const replacementPayable = await test.step("clear the closure blocker and reject its old cursor after replacement", async () => {
      const before = closureReadFootprint();
      await expectClosureVendorPayables(0);
      await operator.goto(`${vendorPayablesPath}?after=${cost.journalTransactionId}`);
      await expect(operator.getByText("This vendor payable page is unavailable", { exact: true })).toBeVisible();
      const firstPage = operator.getByRole("link", { name: "First page", exact: true });
      await expect(firstPage).toHaveAttribute("href", vendorPayablesPath);
      await firstPage.click();
      await expect(operator.getByText("No unsettled vendor payables to review.", { exact: true })).toBeVisible();
      await operator.goto(detailPath);
      return unchangedClosureRead(before);
    });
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
    expect(new Set([originalPayable.before, reopenedPayable.before, replacementPayable.before]).size).toBe(3);
    await testInfo.attach("closure-vendor-payables", { contentType: "application/json", body: JSON.stringify({
      organizationId: statementInput.organizationId, workOrderId: order.workOrderId, maintenanceRequestId: order.requestId,
      costTransactionId: cost.journalTransactionId, blockerCounts: [0, 1, 0], ownerAal1Gated: true, ownerAal2Read: true,
      samePropertyNonownerDenied: true, canonicalRepairOpened: true, settledCursorRejected: true, readSideEffects: false,
      readFootprints: { ownerAal1, original: originalPayable, reopened: reopenedPayable, replacement: replacementPayable },
    }) });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
