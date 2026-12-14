import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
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
  } finally {
    await incomingContext.close();
  }
  expect(accounting()).toBe(before);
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
