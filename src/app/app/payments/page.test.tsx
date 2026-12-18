import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperatorReceivablePage, PaymentSummaryItem, ReceivableSummaryItem, WriteOffPage } from "@/lib/data/finance";
import { paymentRegisterCounts, paymentRegisterPage, type PaymentRegisterQuery } from "@/lib/data/operator-payment-register";
import type { ReceivableRegisterQuery } from "@/lib/data/operator-receivable-register";
import type { OperatorSettlementReconciliation, SettlementReconciliationQuery } from "@/lib/data/operator-settlement-reconciliation";
import type { WriteOffQuery } from "@/lib/data/operator-write-off-query";
import PaymentsPage from "./page";

const { workspace, balancesPage, reconciliation, writeOffOptions, properties, activeOrganization, getUser } = vi.hoisted(() => ({
  workspace: vi.fn(), balancesPage: vi.fn(), reconciliation: vi.fn(), writeOffOptions: vi.fn(), properties: vi.fn(), activeOrganization: vi.fn(), getUser: vi.fn(),
}));
vi.mock("@/lib/data/finance", () => ({
  getOperatorPaymentWorkspace: async (id: string, query: PaymentRegisterQuery) => {
    const { payments, ...rest } = await workspace(id, query);
    return { ...rest, register: paymentRegisterPage(payments, query), ...paymentRegisterCounts(payments) };
  }, getOperatorReceivableRegister: balancesPage, getOperatorWriteOffOptions: writeOffOptions,
}));
vi.mock("@/lib/data/operator-settlement-reconciliation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/operator-settlement-reconciliation")>(),
  getOperatorSettlementReconciliation: reconciliation,
}));
vi.mock("@/lib/data/payment-exports", () => ({ getPaymentExportProperties: properties }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const id = (number: number) => `99000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const organizationId = id(90);
const scoped = (payments: PaymentSummaryItem[]) => ({
  mode: "ready", payments,
});
const readyBalances = (overrides: Partial<OperatorReceivablePage> = {}): OperatorReceivablePage => ({
  mode: "ready", items: [], totals: [], total: 0, nextId: null, unavailable: false, ...overrides,
});
const readyWriteOffs = (overrides: Partial<WriteOffPage> = {}): WriteOffPage => ({
  mode: "ready", organizationId, tenancies: [], selected: null, charges: [], total: 0, nextId: null, unavailable: false, ...overrides,
});

function receivable(number: number, balanceMinor: number, currencyCode: ReceivableSummaryItem["currencyCode"], tenancyStatus = "active"): ReceivableSummaryItem {
  return { tenancyId: id(number), propertyName: `Balance fixture ${number}`, unitCode: "101", currencyCode, balanceMinor,
    tenancyStatus, nextDueDate: null, nextDueAmountMinor: null, nextDueStatus: null };
}

const emptyLane = { items: [], total: 0, invalidCursor: false, next: null, after: null };
function readyReconciliation(overrides: Partial<OperatorSettlementReconciliation> = {}): OperatorSettlementReconciliation {
  return { settlements: { ...emptyLane, pendingTotal: 0 }, exceptions: emptyLane, conflicts: emptyLane, ...overrides };
}

function settlement(reconciliationStatus: string, matchedCount: number): OperatorSettlementReconciliation["settlements"]["items"][number] {
  return { settlementId: id(35), publicReference: "SET-REVIEWED", providerStatus: "paid", reconciliationStatus,
    grossMinor: 50000, feeMinor: 1000, netMinor: 49000, currencyCode: "USD",
    expectedArrivalDate: "2026-12-08", receivedAt: "2026-12-08T12:00:00.000Z", itemCount: 2, matchedCount,
    sortAt: "2026-12-08T12:00:00.000Z", canReadResolutionHistory: false };
}

function payment(number: number, overrides: Partial<PaymentSummaryItem> = {}): PaymentSummaryItem {
  return {
    paymentId: id(number), publicReference: `PAY-${String(number).padStart(3, "0")}`, source: "check",
    propertyName: "Fixture Court", unitCode: "101", householdName: `Household ${number}`, amountMinor: 115000,
    currencyCode: "USD", status: "succeeded", reconciliationStatus: "unreconciled", receivedAt: "2026-12-08T12:00:00.000Z",
    allocatedMinor: 115000, receiptDocumentId: id(number + 50), ...overrides,
  };
}

async function open(query: PaymentRegisterQuery & ReceivableRegisterQuery & SettlementReconciliationQuery & WriteOffQuery = {}) {
  return render(await PaymentsPage({ searchParams: Promise.resolve(query) }));
}

function mobileRows() {
  return Array.from(screen.getByRole("region", { name: "Recent payments" }).querySelectorAll("[data-mobile-record]"));
}

beforeEach(() => {
  activeOrganization.mockReset().mockResolvedValue(organizationId);
  workspace.mockReset().mockResolvedValue(scoped([]));
  balancesPage.mockReset().mockResolvedValue(readyBalances());
  writeOffOptions.mockReset().mockResolvedValue(readyWriteOffs());
  reconciliation.mockReset().mockResolvedValue(readyReconciliation());
  properties.mockReset().mockResolvedValue([]);
  getUser.mockReset().mockResolvedValue({ data: { user: { id: id(91) } }, error: null });
});
afterEach(cleanup);

test("finds an exact external reference without choosing between properties or changing summaries", async () => {
  const a = payment(1, { externalReference: "CHECK-210", propertyName: "Fixture North" });
  const b = payment(2, { externalReference: "CHECK-210", source: "external_bank_transfer", propertyName: "Fixture South" });
  workspace.mockResolvedValue(scoped([a, b, payment(3, { externalReference: "CHECK-2100" })]));
  await open({ paymentReference: " check-210 " });
  expect(workspace).toHaveBeenCalledWith(organizationId, { paymentReference: " check-210 " });
  expect(screen.getByRole("searchbox", { name: "Payment or external reference" })).toHaveValue("check-210");
  expect(screen.getByText("Showing 1–2 of 2 payments")).toBeVisible();
  expect(mobileRows().map((row) => row.getAttribute("href"))).toEqual([`/app/payments/${b.paymentId}`, `/app/payments/${a.paymentId}`]);
  expect(mobileRows()[0]).toHaveTextContent("Fixture South");
  expect(mobileRows()[1]).toHaveTextContent("Fixture North");
  expect(within(screen.getByText("Collected payments").parentElement!).getByText("3")).toBeVisible();
});

test("uses the exact public reference without exposing a payment outside the scoped projection", async () => {
  const receipt = payment(5);
  workspace.mockResolvedValueOnce(scoped([receipt, payment(6)]));
  const matching = await open({ paymentReference: "pay-005" });
  expect(mobileRows()).toHaveLength(1);
  expect(mobileRows()[0]).toHaveAttribute("href", `/app/payments/${receipt.paymentId}`);
  matching.unmount();

  workspace.mockResolvedValueOnce(scoped([payment(6)]));
  await open({ paymentReference: "pay-005" });
  expect(screen.getByText("No payments match that exact reference.")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Recent payments" })).not.toBeInTheDocument();
});

test("keeps a stable scoped page after a new payment arrives at the front", async () => {
  const rows = Array.from({ length: 30 }, (_, index) => payment(index + 1));
  workspace.mockResolvedValueOnce(scoped(rows));
  const first = await open();
  expect(mobileRows()).toHaveLength(25);
  expect(mobileRows().at(-1)).toHaveTextContent("PAY-006");
  const after = `payments.${id(6)}.${payment(6).receivedAt}`;
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `/app/payments?paymentAfter=${encodeURIComponent(after)}#recent-payments`);
  first.unmount();

  workspace.mockResolvedValueOnce(scoped([...rows, payment(31, { receivedAt: "2026-12-10T12:00:00.000Z" })]));
  await open({ paymentAfter: after });
  expect(mobileRows().map((row) => row.getAttribute("href"))).toEqual([5, 4, 3, 2, 1].map((index) => `/app/payments/${id(index)}`));
  expect(screen.getByText("Showing 27–31 of 31 payments")).toBeVisible();
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", "/app/payments#recent-payments");
});

test("rejects a cursor for a different reference and provides an exact filter reset", async () => {
  workspace.mockResolvedValueOnce(scoped([payment(1), payment(2)]));
  await open({ paymentReference: "PAY-001", paymentAfter: `payments.${id(2)}.${payment(2).receivedAt}` });
  expect(screen.getByText(/This payment page is unavailable/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", "/app/payments?paymentReference=PAY-001#recent-payments");
  expect(screen.queryByRole("region", { name: "Recent payments" })).not.toBeInTheDocument();
});

test("requires a fresh page when the cursor payment gains a received date", async () => {
  workspace.mockResolvedValueOnce(scoped([payment(1), payment(2)]));
  await open({ paymentAfter: `payments.${id(2)}.unrecorded` });
  expect(screen.getByText(/This payment page is unavailable/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", "/app/payments#recent-payments");
  expect(screen.queryByRole("region", { name: "Recent payments" })).not.toBeInTheDocument();
});

test("retains the exact received instant for a returned payment and leaves an unconfirmed date empty", async () => {
  const receivedAt = "2026-12-10T00:01:00+02:00";
  workspace.mockResolvedValueOnce(scoped([
    payment(1, { receivedAt, status: "returned", amountMinor: 12525, currencyCode: "CAD" }),
    payment(2, { receivedAt: null, receiptDocumentId: null, status: "failed", source: "provider", allocatedMinor: 0 }),
  ]));
  await open();
  const [failed, returned] = mobileRows();
  expect(failed).toHaveTextContent("No received date");
  expect(failed.querySelector("time")).toBeNull();
  expect(returned).toHaveTextContent("returned");
  expect(returned).toHaveTextContent(new Intl.NumberFormat("en-US", { currency: "CAD", style: "currency" }).format(125.25));
  expect(returned.querySelector("time")).toHaveAttribute("datetime", receivedAt);
  expect(returned.querySelector("time")).toHaveTextContent(new Date(receivedAt).toLocaleDateString());
});

test("counts only remaining unapplied cash after a partial refund and keeps the existing review statuses", async () => {
  const retained = payment(1, { source: "provider", amountMinor: 1000, allocatedMinor: 800, unappliedMinor: 200 });
  const reviewStatuses = ["pending", "created", "failed", "returned"].map((status, index) => payment(index + 2, {
    source: "provider", status, unappliedMinor: 0,
  }));
  const fullyRefunded = payment(6, { source: "provider", status: "refunded", unappliedMinor: 0 });

  workspace.mockResolvedValueOnce(scoped([retained, ...reviewStatuses, fullyRefunded]));
  const before = await open();
  expect(within(screen.getByText("Payments to review").parentElement!).getByText("5")).toBeVisible();
  before.unmount();

  workspace.mockResolvedValueOnce(scoped([
    { ...retained, status: "partially_refunded", unappliedMinor: 0 }, ...reviewStatuses, fullyRefunded,
  ]));
  await open();
  expect(within(screen.getByText("Payments to review").parentElement!).getByText("4")).toBeVisible();
  const record = mobileRows().find((row) => row.getAttribute("href") === `/app/payments/${retained.paymentId}`);
  expect(record).toHaveTextContent("$10.00");
  expect(record).toHaveTextContent("partially refunded");
});

test("keeps a funded payment visible for review when the older summary omits the ledger balance", async () => {
  workspace.mockResolvedValueOnce(scoped([
    payment(1, { source: "provider", amountMinor: 1000, allocatedMinor: 800 }),
    payment(2, { source: "provider", amountMinor: 1000, allocatedMinor: 1000 }),
  ]));
  await open();
  expect(within(screen.getByText("Payments to review").parentElement!).getByText("1")).toBeVisible();
});

test("keeps outstanding receivables and former-tenancy credits separate in each currency", async () => {
  balancesPage.mockResolvedValueOnce(readyBalances({ items: [
    receivable(1, 50000, "USD"), receivable(2, -50000, "USD", "closed"),
    receivable(3, 12025, "CAD"), receivable(4, -7525, "CAD", "closed"), receivable(5, 0, "MXN"),
  ], total: 5, totals: [{ currencyCode: "USD", outstandingMinor: 50000, creditMinor: 50000 },
    { currencyCode: "CAD", outstandingMinor: 12025, creditMinor: 7525 }] }));
  await open();
  const metric = within(screen.getByText("Outstanding", { exact: true }).parentElement!);
  expect(metric.getByText("2 currencies")).toHaveClass("text-[var(--finance-accent)]");
  expect(metric.getByText("USD $500.00 · CAD CA$120.25")).toBeVisible();
  expect(metric.getByText("Resident credits").parentElement).toHaveTextContent("Resident credits · USD $500.00 · CAD CA$75.25");
  const balances = within(screen.getByRole("heading", { name: "Resident balances" }).closest("section")!);
  const former = within(balances.getByText("Balance fixture 2").parentElement!.parentElement!);
  expect(former.getByText("Unit 101 · Former tenancy")).toBeVisible();
  expect(former.getByText("-$500.00")).toBeVisible();
  expect(balances.getByText("-CA$75.25")).toBeVisible();
});

test("shows a credit-only currency without presenting it as outstanding", async () => {
  balancesPage.mockResolvedValueOnce(readyBalances({ items: [receivable(2, -50000, "USD", "closed"), receivable(5, 0, "MXN")],
    total: 2, totals: [{ currencyCode: "USD", outstandingMinor: 0, creditMinor: 50000 }] }));
  await open();
  const metric = within(screen.getByText("Outstanding", { exact: true }).parentElement!);
  expect(metric.getByText("No outstanding receivables")).toBeVisible();
  expect(metric.getByText("Resident credits").parentElement).toHaveTextContent("Resident credits · USD $500.00");
});

test("uses workspace balance totals outside the selected property or page and retains the payment search", async () => {
  const selected = id(90);
  const after = `balances.${selected}.${id(25)}`;
  properties.mockResolvedValueOnce([{ id: selected, name: "Fixture Court", bookId: id(34), bookName: "Fixture book" }]);
  balancesPage.mockResolvedValueOnce(readyBalances({ items: [receivable(26, -1250, "USD", "closed")], total: 26,
    totals: [{ currencyCode: "USD", outstandingMinor: 53000, creditMinor: 1250 }] }));
  await open({ paymentReference: "CHECK-1", balanceProperty: selected, balanceAfter: after });

  expect(balancesPage).toHaveBeenCalledExactlyOnceWith(organizationId, {
    paymentReference: "CHECK-1", balanceProperty: selected, balanceAfter: after,
  });
  expect(screen.getByRole("combobox", { name: "Balance property" })).toHaveValue(selected);
  expect(screen.getByRole("link", { name: "First balance page" })).toHaveAttribute(
    "href", `/app/payments?paymentReference=CHECK-1&balanceProperty=${selected}#resident-balances`,
  );
  expect(screen.getByRole("link", { name: "Balance fixture 26" })).toHaveAttribute(
    "href", `/app/payments?paymentReference=CHECK-1&balanceProperty=${selected}&balanceTenancy=${id(26)}#resident-balances`,
  );
  expect(screen.getByRole("link", { name: "Clear reference" })).toHaveAttribute(
    "href", `/app/payments?balanceProperty=${selected}&balanceAfter=${after}#recent-payments`,
  );
  const metric = within(screen.getByText("Outstanding", { exact: true }).parentElement!);
  expect(metric.getByText("USD $530.00")).toBeVisible();
  expect(metric.getByText("Resident credits").parentElement).toHaveTextContent("Resident credits · USD $12.50");
  expect(screen.getByText("Showing 1 of 26 resident balances")).toBeVisible();
});

test("distinguishes an unavailable balance read from a genuine zero and keeps the payment register available", async () => {
  workspace.mockResolvedValueOnce(scoped([payment(1)]));
  balancesPage.mockResolvedValueOnce(readyBalances({ mode: "error" }));
  await open();
  expect(screen.getByText("Current balances unavailable")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Resident balances unavailable" })).toBeVisible();
  expect(screen.queryByText("No outstanding receivables")).not.toBeInTheDocument();
  expect(mobileRows()[0]).toHaveTextContent("PAY-001");
});

test("pages write-off tenancies without loading charge controls and preserves the other searches", async () => {
  const tenancy = { tenancyId: id(40), propertyName: "Fixture Court", unitCode: "101", householdName: "Former household",
    tenancyStatus: "closed", currencyCode: "USD" } as const;
  writeOffOptions.mockResolvedValueOnce(readyWriteOffs({ tenancies: [tenancy], total: 26, nextId: tenancy.tenancyId }));
  await open({ paymentReference: "PAY-001", balanceTenancy: id(43), writeOffAfter: `write-offs.${id(38)}` });
  expect(writeOffOptions).toHaveBeenCalledExactlyOnceWith(organizationId, null, id(38));
  expect(screen.getByRole("link", { name: "Write off uncollectible for Former household" })).toHaveAttribute(
    "href", `/app/payments?paymentReference=PAY-001&balanceTenancy=${id(43)}&writeOffTenancy=${id(40)}#write-offs`,
  );
  expect(screen.getByRole("link", { name: "Next write-off page" })).toHaveAttribute(
    "href", `/app/payments?paymentReference=PAY-001&balanceTenancy=${id(43)}&writeOffAfter=write-offs.${id(40)}#write-offs`,
  );
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(getUser).not.toHaveBeenCalled();
});

test("only enables a selected write-off with a verified operator", async () => {
  const selected = { tenancyId: id(40), propertyName: "Fixture Court", unitCode: "101", householdName: "Former household",
    tenancyStatus: "closed", currencyCode: "USD" } as const;
  writeOffOptions.mockResolvedValue(readyWriteOffs({ selected, total: 1,
    charges: [{ chargeId: id(41), description: "Former rent", dueDate: "2026-09-20", remainingMinor: 1500 }] }));
  getUser.mockResolvedValueOnce({ data: { user: null }, error: new Error("Authentication unavailable") });
  const unavailable = await open({ writeOffTenancy: selected.tenancyId });
  expect(screen.getByRole("alert")).toHaveTextContent("Reopen this page with your signed-in account");
  expect(screen.getByRole("checkbox", { name: /Former rent/ })).toBeDisabled();
  unavailable.unmount();
  await open({ writeOffTenancy: selected.tenancyId });
  expect(screen.getByRole("checkbox", { name: /Former rent/ })).toBeEnabled();
  expect(getUser).toHaveBeenCalledTimes(2);
});

test("keeps a waived or resolved batch unreconciled after the last exception leaves the queue", async () => {
  // The database fixture closes the last exception while preserving the batch's unreconciled status.
  reconciliation.mockResolvedValueOnce(readyReconciliation({ settlements: { ...emptyLane, total: 1, pendingTotal: 1, items: [settlement("unreconciled", 1)] } }));
  await open();
  expect(screen.getByText("0 open")).toBeVisible();
  expect(screen.getByRole("heading", { name: "No open exceptions" })).toBeVisible();
  expect(screen.getByText("unreconciled", { exact: true })).toBeVisible();
  expect(screen.getByText("Some settlement batches still need reconciliation.")).toBeVisible();
  expect(screen.queryByText("All listed settlement batches are reconciled.")).not.toBeInTheDocument();
});

test("confirms reconciliation for a verified reconciled payout with an empty exception queue", async () => {
  reconciliation.mockResolvedValueOnce(readyReconciliation({ settlements: { ...emptyLane, total: 1, pendingTotal: 0, items: [settlement("reconciled", 2)] } }));
  await open();
  expect(screen.getByText("0 open")).toBeVisible();
  expect(screen.getByText("reconciled", { exact: true })).toBeVisible();
  expect(screen.getByText("All listed settlement batches are reconciled.")).toBeVisible();
});

test("reports unavailable payments, settlements and exceptions without claiming they are empty", async () => {
  workspace.mockResolvedValueOnce({ ...scoped([]), mode: "error", requestId: "payment-read-error" });
  reconciliation.mockResolvedValueOnce(readyReconciliation({
    settlements: { ...emptyLane, total: null, pendingTotal: null },
    exceptions: { ...emptyLane, total: null },
  }));
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("Refresh the page to try again.");
  expect(screen.getByRole("alert")).not.toHaveTextContent("payment-read-error");
  expect(screen.getByRole("heading", { name: "Recent payments unavailable" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Provider settlements unavailable" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Exception queue unavailable" })).toBeVisible();
  expect(screen.getByText("Current count unavailable")).toBeVisible();
  expect(screen.queryByText("0 open")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "No payments recorded" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "No settlements imported" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "No open exceptions" })).not.toBeInTheDocument();
});

test("keeps payment reference input during a read failure without reporting an unmatched reference or stale cursor", async () => {
  workspace.mockResolvedValueOnce({ ...scoped([]), mode: "error" });
  await open({ paymentReference: "PAY-001", paymentAfter: `payments.${id(1)}.${payment(1).receivedAt}` });
  expect(screen.getByRole("searchbox", { name: "Payment or external reference" })).toHaveValue("PAY-001");
  expect(screen.getByRole("heading", { name: "Recent payments unavailable" })).toBeVisible();
  expect(screen.queryByText("No payments match that exact reference.")).not.toBeInTheDocument();
  expect(screen.queryByText(/This payment page is unavailable/)).not.toBeInTheDocument();
});

test("still validates a payment reference while the workspace read is unavailable", async () => {
  workspace.mockResolvedValueOnce({ ...scoped([]), mode: "error" });
  await open({ paymentReference: "a".repeat(161) });
  expect(screen.getByText("Enter a payment or external reference with at most 160 characters.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Clear reference" })).toHaveAttribute("href", "/app/payments#recent-payments");
  expect(screen.getByRole("heading", { name: "No settlements imported" })).toBeVisible();
});

test.each(["ready", "setup"])("keeps the empty payment and settlement states when the workspace is %s", async (mode) => {
  workspace.mockResolvedValueOnce({ ...scoped([]), mode });
  await open();
  expect(screen.getByRole("heading", { name: "No payments recorded" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "No settlements imported" })).toBeVisible();
});

test("links to exact resolution history only when the settlement reader reports access", async () => {
  const accessible = { ...settlement("unreconciled", 1), canReadResolutionHistory: true };
  const other = { ...settlement("reconciled", 2), settlementId: id(36), publicReference: "SET-OTHER" };
  reconciliation.mockResolvedValueOnce(readyReconciliation({ settlements: { ...emptyLane, total: 2, pendingTotal: 1, items: [accessible, other] } }));
  await open();
  expect(screen.getByRole("link", { name: "Resolution history for SET-REVIEWED" })).toHaveAttribute(
    "href", `/app/payments/settlements/${accessible.settlementId}/history`,
  );
  expect(screen.queryByRole("link", { name: "Resolution history for SET-OTHER" })).not.toBeInTheDocument();
});

test("uses the full pending batch total even on a page of reconciled batches", async () => {
  const visible = settlement("reconciled", 2);
  reconciliation.mockResolvedValueOnce(readyReconciliation({ settlements: { ...emptyLane, total: 26, pendingTotal: 1,
    items: [visible], next: { id: visible.settlementId, at: visible.sortAt } } }));
  await open();
  expect(screen.getByText("Showing 1 of 26 settlement batches")).toBeVisible();
  expect(screen.getByText("Some settlement batches still need reconciliation.")).toBeVisible();
  expect(screen.queryByText("All listed settlement batches are reconciled.")).not.toBeInTheDocument();
});

test("recovers only the stale exception page and keeps the payment, balance and settlement context", async () => {
  const visible = settlement("reconciled", 2);
  const settlementAfter = `settlements.${visible.settlementId}.${visible.sortAt}`;
  const balanceAfter = `balances.all.${id(48)}`;
  reconciliation.mockResolvedValueOnce(readyReconciliation({
    settlements: { ...emptyLane, total: 32, pendingTotal: 1, after: { id: visible.settlementId, at: visible.sortAt }, items: [visible] },
    exceptions: { ...emptyLane, total: 29, invalidCursor: true },
  }));
  await open({ paymentReference: "PAY-7", balanceAfter, settlementAfter, exceptionAfter: "stale" });
  const recovery = screen.getByRole("link", { name: "First exception page" }).getAttribute("href");
  const url = new URL(recovery!, "http://localhost");
  expect(url.hash).toBe("#open-reconciliation-exceptions");
  expect(Object.fromEntries(url.searchParams)).toEqual({ paymentReference: "PAY-7", balanceAfter, settlementAfter });
  expect(screen.getByText("This exception page is unavailable.")).toBeVisible();
  expect(screen.getByText("29 open")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "No open exceptions" })).not.toBeInTheDocument();
});
