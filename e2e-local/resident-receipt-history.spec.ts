import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { seedResidentPaymentReceipts } from "../scripts/resident-payment-receipt-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const path = "/home/receipts";
const receiptHref = (id: string) => `/receipts/${id}`;
const receiptHistoryHref = (id: string) => `${receiptHref(id)}?from=receipt-history`;
const spanishHistory = `${path}?lang=es-MX`;
const spanishReceipt = (id: string) => `${receiptHistoryHref(id)}&lang=es-MX`;
const spanishPayments = "/payments/new?lang=es-MX";
const receiptsList = (page: Page) => page.getByRole("list", { name: "Payment receipts" });
const spanishList = (page: Page) => page.getByRole("list", { name: "Recibos de pago" });
const listed = (page: Page) => receiptsList(page).getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));

test("a former resident finds an exact older check receipt through bounded receipt history", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareLocalMaintenance();
  const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const email = `incoming-receipt-${randomUUID()}@example.invalid`;
  const password = `fixture-${randomUUID()}`;
  const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user?.email_confirmed_at) throw new Error("Synthetic incoming resident was unavailable.");
  const { receipts, newReceipt, accounting, originalTenancyId, incomingTenancyId } = seedResidentPaymentReceipts(fixture, { id: data.user.id, email });
  const before = accounting();
  const oldest = receipts.at(-1)!;
  const oldestHref = receiptHref(oldest.receiptDocumentId);
  const oldestHistoryHref = receiptHistoryHref(oldest.receiptDocumentId);
  const formerRemainingMinor = 107400;
  let checkoutPosts = 0;

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, fixture.resident.email, fixture.password, "/home");
  const recentPayments = page.getByRole("region", { name: "Recent payments" });
  await expect(recentPayments.getByRole("link", { name: "Receipt", exact: true })).toHaveCount(4);
  await expect(recentPayments.locator(`a[href="${oldestHref}?from=resident-home"]`)).toHaveCount(0);
  await recentPayments.getByRole("link", { name: "Receipt history", exact: true }).click();
  await expect(page).toHaveURL(path);
  await expect(page.getByRole("heading", { name: "Receipt history", exact: true })).toBeVisible();
  await expect(receiptsList(page).getByRole("listitem")).toHaveCount(20);
  expect(await listed(page)).toEqual(receipts.slice(0, 20).map(({ receiptDocumentId }: { receiptDocumentId: string }) => receiptHistoryHref(receiptDocumentId)));
  await page.getByRole("link", { name: "Next page", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("after") === `receipts.${receipts[19].paymentId}`);
  await expect(receiptsList(page).getByRole("listitem")).toHaveCount(6);
  expect(await listed(page)).toEqual(receipts.slice(20).map(({ receiptDocumentId }: { receiptDocumentId: string }) => receiptHistoryHref(receiptDocumentId)));
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await receiptsList(page).locator(`a[href="${oldestHistoryHref}"]`).click();
  await expect(page).toHaveURL(oldestHistoryHref);
  await expect(page.getByRole("heading", { name: "Payment receipt", exact: true })).toBeVisible();
  await expect(page.getByText(oldest.publicReference, { exact: true })).toBeVisible();
  await expect(page.getByText("$1.00", { exact: true }).first()).toBeVisible();
  const back = page.getByRole("link", { name: "Back", exact: true });
  await expect(back).toHaveAttribute("href", path);
  await back.click();
  await expect(page).toHaveURL(path);
  await expect(receiptsList(page).getByRole("listitem")).toHaveCount(20);
  await page.goto(oldestHref);
  await expect(back).toHaveAttribute("href", "/app/payments");

  await page.goto(`${path}?after=receipts.${newReceipt.paymentId}`);
  await expect(page.getByText("Receipt page unavailable", { exact: true })).toBeVisible();
  await expect(receiptsList(page)).toHaveCount(0);
  await page.getByRole("link", { name: "Start from the first page", exact: true }).click();
  await expect(receiptsList(page).getByRole("listitem")).toHaveCount(20);

  await test.step("reach the same historical receipt in Spanish from a separate signed-in browser", async () => {
    const spanishContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
    try {
      const spanish = await spanishContext.newPage();
      spanish.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/resident-payment-sessions") checkoutPosts++;
      });
      await signIn(spanish, fixture.resident.email, fixture.password, "/home");
      await spanish.goto("/home?lang=es-MX");
      const paymentRegion = spanish.getByRole("region", { name: "Pagos recientes" });
      const pay = paymentRegion.getByRole("link", { name: "Pagos", exact: true });
      await expect(pay).toHaveAttribute("href", spanishPayments);
      await pay.click();
      await expect(spanish).toHaveURL(spanishPayments);
      await expect(spanish.locator('[lang="es-MX"]').getByRole("heading", { name: "Hacer un pago", exact: true })).toBeVisible();
      await expect(spanish.getByRole("combobox", { name: "Vivienda" })).toHaveValue(originalTenancyId);
      await expect(spanish.getByRole("option", { name: /Arrendamiento anterior$/ })).toHaveCount(1);
      await expect(spanish.getByLabel("Importe del pago (USD)")).toHaveValue("");
      const due = new Intl.NumberFormat("es-MX", { style: "currency", currency: "USD" }).format(formerRemainingMinor / 100);
      await expect(spanish.getByText(`· ${due} pendientes`, { exact: false })).toBeVisible();
      await expect(spanish.getByText("Los pagos en línea no están disponibles", { exact: true })).toBeVisible();
      await expect(spanish.getByRole("button", { name: "Revisar pago", exact: true })).toBeDisabled();
      await expect(spanish.getByText("La autorización de pago está en inglés.", { exact: true })).toBeVisible();

      // Model only the returning URL. The browser must never contact the payment-session endpoint.
      await spanish.goto("/payments/new?payment=returned&checkout_session_id=cs_fixture_return_only");
      await expect(spanish.getByText("Payment submitted for confirmation", { exact: true })).toBeVisible();
      const language = spanish.getByRole("link", { name: "Español (México)", exact: true });
      await expect(language).toHaveAttribute("href", "/payments/new?payment=returned&lang=es-MX");
      await language.click();
      await expect(spanish).toHaveURL("/payments/new?payment=returned&lang=es-MX");
      await expect(spanish.getByText("Regresaste de Stripe", { exact: true })).toBeVisible();
      await expect(spanish.getByText(`· ${due} pendientes`, { exact: false })).toBeVisible();
      await expect(spanish.getByRole("button", { name: "Revisar pago", exact: true })).toBeDisabled();
      await spanish.goto("/payments/new?payment=canceled&lang=es-MX");
      await expect(spanish.getByText("Saliste de Stripe Checkout", { exact: true })).toBeVisible();
      await expect(spanish.getByText("Regresaste de Stripe", { exact: true })).toHaveCount(0);
      await spanish.getByRole("main").getByRole("link", { name: "Inicio", exact: true }).click();
      await expect(spanish).toHaveURL("/home?lang=es-MX");

      const history = paymentRegion.getByRole("link", { name: "Historial de recibos", exact: true });
      await expect(history).toHaveAttribute("href", spanishHistory);
      await history.click();
      await expect(spanish).toHaveURL(spanishHistory);
      await expect(spanish.getByRole("heading", { name: "Historial de recibos", exact: true })).toBeVisible();
      await expect(spanish.locator('[lang="es-MX"]', { has: spanishList(spanish) })).toHaveCount(1);
      await expect(spanishList(spanish).getByRole("listitem")).toHaveCount(20);
      await spanish.getByRole("link", { name: "Siguiente página", exact: true }).click();
      await expect(spanish).toHaveURL((url) => url.pathname === path && url.searchParams.get("lang") === "es-MX"
        && url.searchParams.get("after") === `receipts.${receipts[19].paymentId}`);
      await expect(spanishList(spanish).getByRole("listitem")).toHaveCount(6);
      const spanishHrefs = await spanishList(spanish).getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
      expect(spanishHrefs).toEqual(receipts.slice(20).map(({ receiptDocumentId }: { receiptDocumentId: string }) => spanishReceipt(receiptDocumentId)));
      await expect.poll(() => spanish.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

      const exact = spanishList(spanish).locator(`a[href="${spanishReceipt(oldest.receiptDocumentId)}"]`);
      await exact.click();
      await expect(spanish).toHaveURL(spanishReceipt(oldest.receiptDocumentId));
      await expect(spanish.getByRole("main")).toHaveAttribute("lang", "es-MX");
      await expect(spanish.getByRole("heading", { name: "Recibo de pago", exact: true })).toBeVisible();
      await expect(spanish.getByText(oldest.publicReference, { exact: true })).toBeVisible();
      const money = new Intl.NumberFormat("es-MX", { style: "currency", currency: "USD" }).format(1);
      await expect(spanish.getByText(money, { exact: true }).first()).toBeVisible();
      await expect(spanish.getByText(/· Cheque$/)).toBeVisible();
      const returnLink = spanish.getByRole("link", { name: "Volver", exact: true });
      await expect(returnLink).toHaveAttribute("href", spanishHistory);
      await returnLink.click();
      await expect(spanish).toHaveURL(spanishHistory);
      await expect(spanishList(spanish).getByRole("listitem")).toHaveCount(20);

      await spanish.goto(`${spanishHistory}&after=receipts.${newReceipt.paymentId}`);
      await expect(spanish.getByText("Página de recibos no disponible", { exact: true })).toBeVisible();
      await expect(spanishList(spanish)).toHaveCount(0);
      await spanish.getByRole("link", { name: "Volver a la primera página", exact: true }).click();
      await expect(spanish).toHaveURL(spanishHistory);
      await expect(spanishList(spanish).getByRole("listitem")).toHaveCount(20);
      await spanish.getByRole("link", { name: "Volver al inicio", exact: true }).click();
      await expect(spanish).toHaveURL("/home?lang=es-MX");
    } finally {
      await spanishContext.close();
    }
  });

  const incomingContext = await browser.newContext({ baseURL });
  try {
    const incoming = await incomingContext.newPage();
    await signIn(incoming, email, password, path);
    expect(await listed(incoming)).toEqual([receiptHistoryHref(newReceipt.receiptDocumentId)]);
    await incoming.goto(oldestHistoryHref);
    await expect(incoming.getByText("Receipt unavailable", { exact: true })).toBeVisible();
    await expect(incoming.getByText(oldest.publicReference, { exact: true })).toHaveCount(0);
    await incoming.goto(spanishReceipt(oldest.receiptDocumentId));
    await expect(incoming.getByText("Recibo no disponible", { exact: true })).toBeVisible();
    await expect(incoming.getByText(oldest.publicReference, { exact: true })).toHaveCount(0);
    await incoming.goto(spanishPayments);
    await expect(incoming.getByRole("combobox", { name: "Vivienda" })).toHaveValue(incomingTenancyId);
    await expect(incoming.locator(`option[value="${originalTenancyId}"]`)).toHaveCount(0);
    expect(accounting()).toBe(before);

    await test.step("show the same older receipt after the operator records an external check return", async () => {
      const { org, sql, read, admin, book, property } = fixture;
      const payment = quote(oldest.paymentId);
      const reason = "Synthetic check return confirmed outside Crecy after handback";
      const paymentState = () => read<{ journalId: string; amountMinor: number; status: string; tenancyId: string; receiptId: string;
        originalJournal: unknown; originalLines: unknown; receipt: unknown; allocations: { id: string; chargeId: string; amountMinor: number; reversed: boolean }[] }>(`select jsonb_build_object(
        'journalId',p.journal_transaction_id,'amountMinor',p.amount_minor,'status',p.status,'tenancyId',p.tenancy_id,'receiptId',p.receipt_document_id,
        'originalJournal',(select to_jsonb(j) from public.journal_transactions j where j.organization_id=${org} and j.id=p.journal_transaction_id),
        'originalLines',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org} and e.journal_transaction_id=p.journal_transaction_id),
        'receipt',(select to_jsonb(d) from public.documents d where d.organization_id=${org} and d.id=p.receipt_document_id),
        'allocations',(select jsonb_agg(jsonb_build_object('id',a.id,'chargeId',a.charge_id,'amountMinor',a.amount_minor,
          'reversed',a.reversed_at is not null) order by a.id) from public.payment_allocations a where a.organization_id=${org} and a.payment_id=p.id))
        from public.payments p where p.organization_id=${org} and p.id=${payment};`);
      const original = paymentState();
      expect(original).toMatchObject({ receiptId: oldest.receiptDocumentId, amountMinor: 100, tenancyId: originalTenancyId,
        status: "succeeded", journalId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect(original.allocations).toHaveLength(1);
      expect(original.allocations[0]).toMatchObject({ amountMinor: 100, reversed: false });
      expect(original.originalJournal && original.originalLines && original.receipt).toBeTruthy();

      const operatorContext = await browser.newContext({ baseURL });
      let correction: { correctiveJournalTransactionId: string };
      let operationKey: string | undefined;
      try {
        const operator = await operatorContext.newPage();
        await signIn(operator, admin.email, fixture.password, `/app/payments/${oldest.paymentId}`);
        const actions = operator.getByRole("complementary", { name: "Payment actions" });
        await expect(operator.getByRole("heading", { name: oldest.publicReference, exact: true })).toBeVisible();
        await actions.getByLabel("Correction type").selectOption("return");
        await actions.getByLabel("Why is this correction required?").fill(reason);
        await actions.getByRole("button", { name: "Review correction", exact: true }).click();
        await expect(actions.getByText("Final confirmation", { exact: true })).toBeVisible();
        const correctionPath = `/api/v1/payments/${oldest.paymentId}/corrections`;
        const posting = operator.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.origin === baseURL && url.pathname === correctionPath && response.request().method() === "POST";
        });
        await actions.getByRole("button", { name: "Confirm and post correction", exact: true }).click();
        const response = await posting;
        expect(response.status()).toBe(200);
        expect(response.request().postDataJSON()).toEqual({ organizationId: org.slice(1, -1), expectedActorId: admin.id,
          correctionType: "return", reason, expectedStatus: "succeeded", expectedVersion: 1 });
        operationKey = response.request().headers()["idempotency-key"];
        expect(operationKey).toMatch(/^[0-9a-f-]{36}$/);
        correction = await response.json();
        expect(correction).toMatchObject({ paymentId: oldest.paymentId, correctionType: "return", paymentStatus: "returned", version: 2,
          correctiveJournalTransactionId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
        await expect(actions.getByText("Correction posted", { exact: true })).toBeVisible();
      } finally {
        await operatorContext.close();
      }

      const correctiveJournal = quote(correction.correctiveJournalTransactionId);
      const ledger = read<{ effectiveOn: string; originalJournalId: string; entries: unknown[] }>(`select jsonb_build_object(
        'effectiveOn',j.effective_date,'originalJournalId',j.reversal_of_transaction_id,'entries',jsonb_agg(jsonb_build_array(
          a.account_code,e.debit_minor,e.credit_minor,e.accounting_book_id,e.property_id,e.unit_id,e.tenancy_id,e.receivable_account_id) order by a.account_code))
        from public.journal_transactions j join public.journal_entries e on e.organization_id=j.organization_id and e.journal_transaction_id=j.id
        join public.ledger_accounts a on a.organization_id=e.organization_id and a.accounting_book_id=e.accounting_book_id and a.id=e.ledger_account_id
        where j.organization_id=${org} and j.id=${correctiveJournal} and j.source_type='payment_correction' and j.source_id=${payment}
          and j.transaction_type='return' and j.created_by=${quote(admin.id)} and j.currency_code='USD' group by j.id;`);
      const [unitId, receivableAccountId] = sql(`select unit_id,receivable_account_id from public.tenancies
        where organization_id=${org} and id=${quote(originalTenancyId)};`).split("|");
      const dimensions = [book.slice(1, -1), property.slice(1, -1), unitId, originalTenancyId, receivableAccountId];
      expect(ledger.originalJournalId).toBe(original.journalId);
      expect(ledger.entries).toEqual([["1010", 0, 100, ...dimensions], ["1100", 100, 0, ...dimensions]]);
      expect(paymentState()).toEqual({ ...original, status: "returned", allocations: [{ ...original.allocations[0], reversed: true }] });
      const effects = read(`select jsonb_build_object(
        'journals',(select count(*) from public.journal_transactions where organization_id=${org} and source_type='payment_correction' and source_id=${payment}),
        'receipts',(select count(*) from private.idempotency_records where organization_id=${org} and route='ReverseOrCorrectPayment'
          and resource_id=${payment} and actor_user_id=${quote(admin.id)} and idempotency_key=${quote(operationKey)} and state='completed'),
        'audit',(select count(*) from audit.audit_events where organization_id=${org} and resource_id=${payment} and action_code='payment.corrected'),
        'outbox',(select count(*) from private.outbox_events where organization_id=${org} and aggregate_id=${payment} and event_type='payment.corrected'),
        'attempts',(select count(*) from public.payment_attempts where organization_id=${org}),
        'providerEvents',(select count(*) from private.provider_webhook_events where organization_id=${org}));`);
      expect(effects).toEqual({ journals: 1, receipts: 1, audit: 1, outbox: 1, attempts: 0, providerEvents: 0 });
      const afterReturn = accounting();

      await page.goto(spanishHistory);
      await page.getByRole("link", { name: "Siguiente página", exact: true }).click();
      const returned = spanishList(page).locator(`a[href="${spanishReceipt(oldest.receiptDocumentId)}"]`);
      await expect(spanishList(page).getByRole("listitem")).toHaveCount(6);
      await expect(returned.getByText("Devuelto", { exact: true })).toBeVisible();
      await returned.click();
      await expect(page).toHaveURL(spanishReceipt(oldest.receiptDocumentId));
      await expect(page.getByRole("main")).toHaveAttribute("lang", "es-MX");
      await expect(page.getByText(oldest.publicReference, { exact: true })).toBeVisible();
      await expect(page.getByText("Importe recibido", { exact: true }).locator("..")).toContainText(
        new Intl.NumberFormat("es-MX", { style: "currency", currency: "USD" }).format(1));
      const adjustments = page.getByRole("region", { name: "Ajustes de pago registrados" });
      await expect(adjustments.getByText("Devolución externa registrada", { exact: true })).toBeVisible();
      await expect(adjustments.locator("time")).toHaveAttribute("datetime", ledger.effectiveOn);
      await expect(page.getByText(reason, { exact: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Volver", exact: true })).toHaveAttribute("href", spanishHistory);

      await page.goto(oldestHistoryHref);
      await expect(page.getByRole("heading", { name: "Payment receipt", exact: true })).toBeVisible();
      const adjustment = page.getByRole("region", { name: "Posted payment adjustments" });
      await expect(adjustment.getByText("Recorded external return", { exact: true })).toBeVisible();
      await expect(adjustment.getByText("$1.00", { exact: true })).toBeVisible();
      await page.goto("/home");
      const historicalBalance = page.getByRole("region", { name: "Past tenancy balances" });
      await expect(historicalBalance.getByText("$1,075.00", { exact: true })).toBeVisible();

      await incoming.goto(spanishReceipt(oldest.receiptDocumentId));
      await expect(incoming.getByText("Recibo no disponible", { exact: true })).toBeVisible();
      await expect(incoming.getByText(oldest.publicReference, { exact: true })).toHaveCount(0);
      await incoming.goto("/home");
      await expect(incoming.getByRole("region", { name: "Past tenancy balances" })).toHaveCount(0);
      await expect(incoming.getByText("Current balance", { exact: true }).locator("..").getByText("$1,199.00", { exact: true })).toBeVisible();
      expect(accounting()).toBe(afterReturn);
      await testInfo.attach("former-resident-external-check-return", { contentType: "application/json", body: JSON.stringify({
        paymentId: oldest.paymentId, receiptDocumentId: oldest.receiptDocumentId, originalJournalId: original.journalId,
        correctiveJournalId: correction.correctiveJournalTransactionId, returnedMinor: 100, effectiveOn: ledger.effectiveOn,
        formerTenancyId: originalTenancyId, formerBalanceBeforeMinor: formerRemainingMinor, formerBalanceAfterMinor: 107500,
        incomingTenancyId, incomingBalanceMinor: 119900, incomingReceiptDenied: true, exactOriginalPostingAndReceipt: true,
        locales: ["en-US", "es-MX"], bookedReturnVisible: true, privateReasonExcluded: true, readSideEffects: 0, effects,
      }) });
    });
  } finally {
    await incomingContext.close();
  }
  expect(checkoutPosts).toBe(0);
  await testInfo.attach("living-payment-language-readback", { body: JSON.stringify({
    locale: "es-MX", formerTenancyId: originalTenancyId, successorTenancyId: incomingTenancyId, currencyCode: "USD", formerRemainingMinor,
    onlinePaymentDisabled: true, englishAuthorizationRetained: true, simulatedReturnLanguagePreserved: true,
    distinctCanceledStatus: true, originalPostedReceiptId: oldest.receiptDocumentId, originalPostedReceiptReference: oldest.publicReference,
    successorShowsOnlyCurrentTenancy: true, checkoutPosts, ledgerUnchanged: true,
  }), contentType: "application/json" });
  await testInfo.attach("resident-receipt-language-continuity", { body: JSON.stringify({
    locales: ["en-US", "es-MX"], pages: [20, 6], exactSameReceipt: true, paginationLocaleRetained: true,
    returnLocaleRetained: true, spanishSuccessorDenied: true, ledgerUnchanged: true,
  }), contentType: "application/json" });

  await testInfo.attach("historical resident receipt readback", { body: JSON.stringify({
    postedReceipts: 26, pages: [20, 6], exactFormerReceipt: true, foreignCursorDenied: true, successorDenied: true,
    ledgerUnchanged: true, backToResidentReceiptHistory: true, defaultReceiptBackPreserved: true, viewport: 390,
  }), contentType: "application/json" });
});
