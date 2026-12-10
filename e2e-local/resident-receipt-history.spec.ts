import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { seedResidentPaymentReceipts } from "../scripts/resident-payment-receipt-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const path = "/home/receipts";
const receiptHref = (id: string) => `/receipts/${id}`;
const receiptHistoryHref = (id: string) => `${receiptHref(id)}?from=receipt-history`;
const receiptsList = (page: Page) => page.getByRole("list", { name: "Payment receipts" });
const listed = (page: Page) => receiptsList(page).getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));

test("a former resident finds an exact older check receipt through bounded receipt history", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareLocalMaintenance();
  const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const email = `incoming-receipt-${randomUUID()}@example.invalid`;
  const password = `fixture-${randomUUID()}`;
  const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user?.email_confirmed_at) throw new Error("Synthetic incoming resident was unavailable.");
  const { receipts, newReceipt, accounting } = seedResidentPaymentReceipts(fixture, { id: data.user.id, email });
  const before = accounting();
  const oldest = receipts.at(-1)!;
  const oldestHref = receiptHref(oldest.receiptDocumentId);
  const oldestHistoryHref = receiptHistoryHref(oldest.receiptDocumentId);

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, fixture.resident.email, fixture.password, "/home");
  const recentPayments = page.getByRole("region", { name: "Recent payments" });
  await expect(recentPayments.getByRole("link", { name: "Receipt", exact: true })).toHaveCount(4);
  await expect(recentPayments.locator(`a[href="${oldestHref}"]`)).toHaveCount(0);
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

  const incomingContext = await browser.newContext({ baseURL });
  try {
    const incoming = await incomingContext.newPage();
    await signIn(incoming, email, password, path);
    expect(await listed(incoming)).toEqual([receiptHistoryHref(newReceipt.receiptDocumentId)]);
    await incoming.goto(oldestHistoryHref);
    await expect(incoming.getByText("Receipt unavailable", { exact: true })).toBeVisible();
    await expect(incoming.getByText(oldest.publicReference, { exact: true })).toHaveCount(0);
  } finally {
    await incomingContext.close();
  }
  expect(accounting()).toBe(before);
  await testInfo.attach("historical resident receipt readback", { body: JSON.stringify({
    postedReceipts: 26, pages: [20, 6], exactFormerReceipt: true, foreignCursorDenied: true, successorDenied: true,
    ledgerUnchanged: true, backToResidentReceiptHistory: true, defaultReceiptBackPreserved: true, viewport: 390,
  }), contentType: "application/json" });
});
