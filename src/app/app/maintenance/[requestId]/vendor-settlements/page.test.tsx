import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import VendorSettlementHistoryPage from "./page";

const { maintenance, history, activeOrganization, publicConfig } = vi.hoisted(() => ({
  maintenance: vi.fn(), history: vi.fn(), activeOrganization: vi.fn(), publicConfig: vi.fn(),
}));
vi.mock("@/lib/data/maintenance", () => ({ getOperatorWorkOrderDetail: maintenance }));
vi.mock("@/lib/data/vendor-settlement-history", () => ({ getVendorSettlementHistory: history }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: publicConfig }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));

const id = (number: number) => `99000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const organizationId = id(1);
const requestId = id(2);
const workOrderId = id(3);
const original = { id: id(4), date: "2026-11-02", method: "check", externalReference: "CHECK-ORIGINAL",
  reversalReason: "External check voided before clearing." };
const replacement = { ...original, id: id(5), date: "2026-11-03", externalReference: "CHECK-REPLACEMENT", reversalReason: null };
const item = { organizationId, maintenanceRequestId: requestId, title: "Fixture boiler repair", workOrder: { workOrderId } };
const path = `/app/maintenance/${requestId}/vendor-settlements`;

function open(query: { after?: string; receipt?: string } = {}, requestedId = requestId) {
  return VendorSettlementHistoryPage({ params: Promise.resolve({ requestId: requestedId }), searchParams: Promise.resolve(query) });
}

beforeEach(() => {
  publicConfig.mockReset().mockReturnValue({ url: "http://127.0.0.1:54321", publishableKey: "fixture" });
  activeOrganization.mockReset().mockResolvedValue(organizationId);
  maintenance.mockReset().mockResolvedValue({ mode: "ready", item });
  history.mockReset().mockResolvedValue({ mode: "ready", amountMinor: "32000", currency: "USD", items: [replacement], nextId: replacement.id });
});
afterEach(cleanup);

test("pages recorded vendor payments under the exact maintenance request", async () => {
  const first = render(await open());
  expect(maintenance).toHaveBeenCalledWith(organizationId, requestId);
  expect(history).toHaveBeenCalledWith(organizationId, workOrderId, null, null);
  expect(screen.getByRole("link", { name: "Maintenance request" })).toHaveAttribute("href", `/app/maintenance/${requestId}`);
  expect(screen.getByRole("link", { name: replacement.externalReference })).toHaveAttribute("href", `${path}?receipt=${replacement.id}`);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}?after=vendor-payments.${replacement.id}`);
  first.unmount();

  history.mockResolvedValue({ mode: "ready", amountMinor: "32000", currency: "USD", items: [original], nextId: null });
  render(await open({ after: `vendor-payments.${replacement.id}` }));
  expect(history).toHaveBeenLastCalledWith(organizationId, workOrderId, replacement.id, null);
  expect(screen.getByRole("link", { name: original.externalReference })).toHaveAttribute("href", `${path}?receipt=${original.id}`);
  expect(screen.getByText("Corrected", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});

test("opens the older correction with the original paid date and no write controls", async () => {
  history.mockResolvedValue({ mode: "ready", amountMinor: "32000", currency: "CAD", items: [original], nextId: null });
  render(await open({ receipt: original.id }));
  expect(history).toHaveBeenCalledWith(organizationId, workOrderId, null, original.id);
  const receipt = within(screen.getByRole("region", { name: "Vendor payment recorded outside Crecy" }));
  expect(receipt.getByText("Recorded as paid outside Crecy")).toBeVisible();
  expect(receipt.getByText("Corrected")).toBeVisible();
  expect(receipt.getByText(original.date)).toHaveAttribute("datetime", original.date);
  expect(receipt.getByText(original.externalReference)).toBeVisible();
  expect(receipt.getByText(original.reversalReason)).toBeVisible();
  expect(receipt.getByText(new Intl.NumberFormat("en-US", { style: "currency", currency: "CAD" }).format(320))).toBeVisible();
  expect(screen.getByRole("link", { name: "Vendor payment history" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("button", { name: /record|correct|pay/i })).not.toBeInTheDocument();
});

test("denies both a missing scoped payable and another request's receipt", async () => {
  history.mockResolvedValueOnce({ mode: "missing" });
  await expect(open({ receipt: original.id })).rejects.toThrow("NOT_FOUND");
  history.mockResolvedValueOnce({ mode: "ready", amountMinor: "32000", currency: "USD", items: [], nextId: null });
  await expect(open({ receipt: original.id })).rejects.toThrow("NOT_FOUND");
  expect(history).toHaveBeenLastCalledWith(organizationId, workOrderId, null, original.id);
});

test("requires the existing maintenance detail to resolve the same request and workspace", async () => {
  maintenance.mockResolvedValueOnce({ mode: "ready", item: { ...item, organizationId: id(9) } });
  await expect(open({ receipt: original.id })).rejects.toThrow("NOT_FOUND");
  maintenance.mockResolvedValueOnce({ mode: "ready", item: { ...item, maintenanceRequestId: id(8) } });
  await expect(open()).rejects.toThrow("NOT_FOUND");
  expect(history).not.toHaveBeenCalled();
});

test("rejects a foreign cursor and offers a first-page reset with no record data", async () => {
  history.mockResolvedValueOnce({ mode: "cursorUnavailable" });
  render(await open({ after: `vendor-payments.${id(7)}` }));
  expect(history).toHaveBeenCalledWith(organizationId, workOrderId, id(7), null);
  expect(screen.getByText("Vendor payment page unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("list", { name: "Recorded vendor payments" })).not.toBeInTheDocument();
});

const demoRequestId = "a0000000-0000-4000-8000-000000000001";

test("opens the exact demo maintenance request without a payable or a connected read", async () => {
  publicConfig.mockReturnValue(null);
  maintenance.mockResolvedValue({ mode: "setup", item: { maintenanceRequestId: demoRequestId, title: "Kitchen sink is leaking", workOrder: null } });
  render(await open({}, demoRequestId));
  expect(maintenance).toHaveBeenCalledExactlyOnceWith(null, demoRequestId);
  expect(activeOrganization).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: "Vendor payment history" })).toBeVisible();
  expect(screen.getByText("Kitchen sink is leaking")).toBeVisible();
  expect(screen.getByText("No vendor payment receipts in this preview")).toBeVisible();
  expect(screen.getByRole("link", { name: "Maintenance request" })).toHaveAttribute("href", `/app/maintenance/${demoRequestId}`);
  expect(screen.queryByRole("list", { name: "Recorded vendor payments" })).not.toBeInTheDocument();
});

test("denies demo receipt and cursor links and unknown requests", async () => {
  publicConfig.mockReturnValue(null);
  await expect(open({ receipt: original.id }, demoRequestId)).rejects.toThrow("NOT_FOUND");
  await expect(open({ after: `vendor-payments.${original.id}` }, demoRequestId)).rejects.toThrow("NOT_FOUND");
  expect(maintenance).not.toHaveBeenCalled();
  maintenance.mockResolvedValue({ mode: "setup" });
  await expect(open()).rejects.toThrow("NOT_FOUND");
  expect(history).not.toHaveBeenCalled();
});

test("requires a selected organization when connected even for the known demo request", async () => {
  activeOrganization.mockResolvedValue(null);
  await expect(open({}, demoRequestId)).rejects.toThrow("NOT_FOUND");
  expect(maintenance).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
});
