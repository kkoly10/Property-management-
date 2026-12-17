import { expect, test, type Page, type Request } from "@playwright/test";
import { prepareRecordedRefundRecoveryFixture } from "../scripts/recorded-refund-recovery-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const origin = "http://127.0.0.1:3284";
const receiptHistory = "/home/receipts?lang=es-MX";

test("the refund initiator recovers a recorded refund after reload without contacting Stripe", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe(origin);
  const fixture = prepareRecordedRefundRecoveryFixture(await prepareLocalMaintenance());
  const { organizationId, paymentId, refundId, receiptDocumentId, publicReference, currencyCode,
    paidMinor, refundMinor, syntheticConnectedAccountId, paymentEventId } = fixture;
  const paymentPath = `/app/payments/${paymentId}`;
  const reconcilePath = `/api/v1/payments/${paymentId}/refunds/${refundId}/reconcile`;
  const receiptPath = `/receipts/${receiptDocumentId}`;
  const residentReceiptPath = `${receiptPath}?from=receipt-history&lang=es-MX`;
  const before = fixture.readback();
  expect(before).toMatchObject({ syntheticPaymentEvents: 1, syntheticRefundEvents: 0, correctiveJournalCount: 0 });

  const contexts = await Promise.all([390, 768, 390].map((width) => browser.newContext({ baseURL, viewport: { width, height: 844 } })));
  const [owner, nonInitiator, formerResident] = contexts;
  const providerActions = new Set([
    `/api/v1/payments/${paymentId}/refunds`, "/api/v1/resident-payment-sessions",
    "/api/v1/payment-connections/stripe/onboarding-link", "/api/v1/payment-connections/stripe/refresh",
  ]);
  let outboundStripeRequests = 0;
  let providerActionRequests = 0;
  const trackProviderRequest = (request: Request) => {
    const url = new URL(request.url());
    if (url.hostname === "stripe.com" || url.hostname.endsWith(".stripe.com")) outboundStripeRequests += 1;
    if (request.method() === "POST" && providerActions.has(url.pathname)) providerActionRequests += 1;
  };
  const amount = (minor: number) => new Intl.NumberFormat("es-MX", { style: "currency", currency: currencyCode }).format(minor / 100);

  async function openFormerReceipt(page: Page) {
    await page.goto(receiptHistory);
    const receipts = page.getByRole("list", { name: "Recibos de pago", exact: true });
    await receipts.locator(`a[href="${residentReceiptPath}"]`).click();
    await expect(page).toHaveURL(`${origin}${residentReceiptPath}`);
    await expect(page.getByRole("heading", { name: "Recibo de pago", exact: true })).toBeVisible();
    await expect(page.getByText(publicReference, { exact: true })).toBeVisible();
    await expect(page.getByText("Importe recibido", { exact: true }).locator("..")).toContainText(amount(paidMinor));
  }

  try {
    for (const context of contexts) context.on("request", trackProviderRequest);
    const [original, staff, resident] = await Promise.all([owner.newPage(), nonInitiator.newPage(), formerResident.newPage()]);
    await signIn(original, fixture.initiator.email, fixture.password, paymentPath);
    await expect(original.locator(`#payment-refund-${refundId}`).getByText("pending", { exact: true })).toBeVisible();
    await original.close();
    const reopened = await owner.newPage();
    await reopened.goto(paymentPath);
    await reopened.reload();
    await expect(reopened.getByRole("heading", { name: publicReference, exact: true })).toBeVisible();
    const refundRow = reopened.locator(`#payment-refund-${refundId}`);
    const check = refundRow.getByRole("button", { name: "Check Stripe status", exact: true });
    await expect(refundRow.getByText("pending", { exact: true })).toBeVisible();
    await expect(check).toBeEnabled();

    await signIn(staff, fixture.nonInitiator.email, fixture.password, paymentPath);
    await expect(staff.getByRole("heading", { name: publicReference, exact: true })).toBeVisible();
    const staffRefund = staff.locator(`#payment-refund-${refundId}`);
    await expect(staffRefund.getByText("pending", { exact: true })).toBeVisible();
    await expect(staffRefund.getByRole("button", { name: "Check Stripe status", exact: true })).toHaveCount(0);
    const denied = await staff.request.post(reconcilePath, {
      headers: { origin }, data: { organizationId, expectedActorId: fixture.nonInitiator.id },
    });
    expect(denied.status()).toBe(404);
    expect(await denied.json()).toEqual({ code: "REFUND_NOT_FOUND", error: "This recorded refund is unavailable." });

    await signIn(resident, fixture.resident.email, fixture.password, "/home");
    const adjustments = resident.getByRole("region", { name: "Ajustes de pago registrados", exact: true });
    await openFormerReceipt(resident);
    await expect(adjustments).toHaveCount(0);
    expect(fixture.readback()).toEqual(before);

    const completed = fixture.completeFromProviderEvent();
    const terminal = fixture.readback();
    expect(terminal).toMatchObject({ syntheticPaymentEvents: 1, syntheticRefundEvents: 1,
      correctiveJournalCount: 1, refundAuditCount: 1, refundOutboxCount: 1, activeAllocatedMinor: paidMinor - refundMinor });
    const { correctiveJournalTransactionId, paymentStatus, refundStatus, refundEffectiveOn, failureCode, providerEvent } = completed;
    expect(completed).toMatchObject({ paymentId, refundId, refundStatus: "succeeded", paymentStatus: "partially_refunded", failureCode: null });
    expect(correctiveJournalTransactionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(providerEvent).toMatchObject({ eventId: `${paymentEventId}Refund`, eventType: "refund.updated",
      payloadSha256: expect.stringMatching(/^[0-9a-f]{64}$/), outcome: "processed" });
    await expect(refundRow.getByText("pending", { exact: true })).toBeVisible();

    const checked = reopened.waitForResponse((response) => new URL(response.url()).pathname === reconcilePath
      && response.request().method() === "POST");
    await check.press("Enter");
    const response = await checked;
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    expect(response.request().postDataJSON()).toEqual({ organizationId, expectedActorId: fixture.initiator.id });
    expect(await response.json()).toEqual({ paymentId, refundId, paymentStatus, refundStatus, correctiveJournalTransactionId, failureCode });
    await expect(refundRow.getByText("succeeded", { exact: true })).toBeVisible();
    await expect(refundRow).toContainText(correctiveJournalTransactionId);
    await expect(check).toHaveCount(0);
    await expect(reopened.getByText("This payment was partially refunded", { exact: true })).toBeVisible();
    await expect(reopened.getByRole("link", { name: "View historical receipt", exact: true })).toHaveAttribute("href", receiptPath);

    await openFormerReceipt(resident);
    const refundAdjustment = adjustments.getByRole("listitem").filter({ hasText: "Reembolso" });
    await expect(refundAdjustment).toHaveCount(1);
    await expect(refundAdjustment).toContainText(amount(refundMinor));
    await expect(refundAdjustment.locator("time")).toHaveAttribute("datetime", refundEffectiveOn);
    await expect(resident.getByText(correctiveJournalTransactionId, { exact: false })).toHaveCount(0);
    await expect(resident.getByRole("link", { name: "Volver", exact: true })).toHaveAttribute("href", receiptHistory);
    expect(fixture.readback()).toEqual(terminal);
    expect(outboundStripeRequests).toBe(0);
    expect(providerActionRequests).toBe(0);

    await testInfo.attach("recorded-refund-after-reload", { contentType: "application/json", body: JSON.stringify({
      organizationId, paymentId, refundId, receiptDocumentId, correctiveJournalTransactionId,
      paymentStatus, refundStatus, refundEffectiveOn, currencyCode, paidMinor, refundMinor,
      pendingAfterReload: true, nonInitiatorDenied: true, reconcileStatus: response.status(),
      terminalReadbackUnchanged: true, formerReceiptPreserved: true, outboundStripeRequests, providerActionRequests,
      syntheticPaymentEvents: terminal.syntheticPaymentEvents, syntheticRefundEvents: terminal.syntheticRefundEvents,
      correctiveJournalCount: terminal.correctiveJournalCount, refundAuditCount: terminal.refundAuditCount,
      refundOutboxCount: terminal.refundOutboxCount, syntheticConnectedAccountId, paymentEventId, providerEvent,
    }) });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
