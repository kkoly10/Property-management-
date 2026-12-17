import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperatorRemittanceReceipt } from "@/lib/data/operator-owner-remittance-history";
import OwnerRemittanceHistoryPage from "./page";

const { rpc, activeOrganization, config } = vi.hoisted(() => ({ rpc: vi.fn(), activeOrganization: vi.fn(), config: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));

const id = (number: number) => `99000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const organizationId = id(31);
const ownerEntityId = id(32);
const propertyId = id(33);
const statementSnapshotId = id(35);
const otherPropertyId = id(36);
const otherOwnerId = id(37);
const otherOrganizationId = id(38);
const path = `/app/owner-statements/${ownerEntityId}/remittances?propertyId=${propertyId}`;

const receipts: OperatorRemittanceReceipt[] = Array.from({ length: 26 }, (_, offset) => ({
  remittanceId: id(offset + 1), publicReference: `REM-${String(offset + 1).padStart(3, "0")}`, amountMinor: 12525, currencyCode: "USD",
  statementSnapshotId: offset === 1 ? null : statementSnapshotId, paidOn: "2026-10-06", recordedAt: "2026-10-07T11:22:00Z",
  externalReference: offset === 0 ? "First external check" : null,
}));
const otherReceipt = { ...receipts[0], remittanceId: id(40), publicReference: "REM-FOREIGN" };
const labels = { ownerName: "Synthetic owner", propertyName: "Synthetic property" };
const ordered = receipts.toReversed();
const result = (items: OperatorRemittanceReceipt[], options: { nextId?: string; cursorAvailable?: boolean } = {}) => ({
  data: { ...labels, items, nextId: options.nextId ?? null, cursorAvailable: options.cursorAvailable ?? true }, error: null,
});
const rpcArgs = {
  p_organization_id: organizationId, p_owner_entity_id: ownerEntityId, p_property_id: propertyId,
  p_after_id: null, p_receipt_id: null, p_limit: 20,
};

function request(query: { propertyId?: string; after?: string; receipt?: string } = {}, actorOwnerId = ownerEntityId) {
  return OwnerRemittanceHistoryPage({ params: Promise.resolve({ ownerEntityId: actorOwnerId }),
    searchParams: Promise.resolve({ propertyId, ...query }) });
}

beforeEach(() => {
  activeOrganization.mockReset().mockResolvedValue(organizationId);
  config.mockReset().mockReturnValue({ url: "https://fixture.example.invalid", publishableKey: "fixture" });
  rpc.mockReset().mockResolvedValue(result(ordered.slice(0, 20), { nextId: id(7) }));
});
afterEach(cleanup);

test("reaches later receipts across stable pages in the exact settlement workspace", async () => {
  const first = render(await request());
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_owner_remittance_history", rpcArgs);
  expect(screen.getByText("20 remittances on this page")).toBeVisible();
  const firstPage = within(screen.getByRole("list", { name: "External remittances" }));
  expect(firstPage.getAllByRole("listitem")).toHaveLength(20);
  expect(firstPage.getAllByRole("link")[0]).toHaveTextContent("REM-026");
  expect(firstPage.getAllByRole("link").at(-1)).toHaveTextContent("REM-007");
  expect(firstPage.queryByText("REM-FOREIGN")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}&after=remittances.${id(7)}`);
  first.unmount();

  rpc.mockResolvedValueOnce(result(ordered.slice(20)));
  render(await request({ after: `remittances.${id(7)}` }));
  expect(rpc).toHaveBeenLastCalledWith("get_operator_owner_remittance_history", { ...rpcArgs, p_after_id: id(7) });
  const secondPage = within(screen.getByRole("list", { name: "External remittances" }));
  expect(secondPage.getAllByRole("listitem")).toHaveLength(6);
  expect(secondPage.getAllByRole("link")[0]).toHaveTextContent("REM-006");
  expect(secondPage.getByRole("link", { name: "REM-001" })).toHaveAttribute("href", `${path}&receipt=${id(1)}&after=remittances.${id(7)}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("link", { name: "Next page" })).not.toBeInTheDocument();
});

test("opens the exact historical receipt and its original statement without settlement controls", async () => {
  rpc.mockResolvedValueOnce(result([receipts[0]]));
  render(await request({ after: `remittances.${id(7)}`, receipt: id(1) }));
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_owner_remittance_history", { ...rpcArgs, p_after_id: id(7), p_receipt_id: id(1) });
  expect(screen.getByRole("heading", { name: "REM-001" })).toBeVisible();
  expect(screen.getByText("First external check")).toBeVisible();
  expect(screen.getByText("Recorded as paid outside Crecy")).toBeVisible();
  expect(screen.getByText("$125.25")).toBeVisible();
  expect(screen.getByRole("link", { name: "Download linked statement CSV" })).toHaveAttribute("href", `/api/v1/owner-statements/${statementSnapshotId}/export`);
  expect(screen.getByRole("link", { name: "Remittance history" })).toHaveAttribute("href", `${path}&after=remittances.${id(7)}`);
  expect(screen.queryByRole("button", { name: /record|pay/i })).not.toBeInTheDocument();
});

test("keeps a legacy remittance reachable without creating a statement link", async () => {
  rpc.mockResolvedValueOnce(result([receipts[1]]));
  render(await request({ receipt: id(2) }));
  expect(screen.getByRole("heading", { name: "REM-002" })).toBeVisible();
  expect(screen.getByText("This receipt has no linked statement.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Download linked statement CSV" })).not.toBeInTheDocument();
});

test("denies known receipts from neighboring tuples and a row outside the active workspace", async () => {
  rpc.mockResolvedValue(result([]));
  await expect(request({ receipt: otherReceipt.remittanceId })).rejects.toThrow("NOT_FOUND");
  rpc.mockResolvedValue({ data: null, error: null });
  await expect(request({ propertyId: otherPropertyId, receipt: id(1) })).rejects.toThrow("NOT_FOUND");
  await expect(request({ receipt: id(1) }, otherOwnerId)).rejects.toThrow("NOT_FOUND");
  activeOrganization.mockResolvedValue(otherOrganizationId);
  rpc.mockResolvedValue({ data: null, error: { code: "42501" } });
  await expect(request({ receipt: id(1) })).rejects.toThrow("NOT_FOUND");
  expect(rpc.mock.calls.map(([, args]) => [args.p_organization_id, args.p_owner_entity_id, args.p_property_id])).toEqual([
    [organizationId, ownerEntityId, propertyId], [organizationId, ownerEntityId, otherPropertyId],
    [organizationId, otherOwnerId, propertyId], [otherOrganizationId, ownerEntityId, propertyId],
  ]);
});

test("refuses a foreign cursor and offers a reset without exposing records", async () => {
  rpc.mockResolvedValueOnce(result([], { cursorAvailable: false }));
  render(await request({ after: `remittances.${otherReceipt.remittanceId}` }));
  expect(screen.getByText("Remittance page unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("list", { name: "External remittances" })).not.toBeInTheDocument();
});

test("recovers the exact receipt even when its originating cursor is unavailable", async () => {
  rpc.mockResolvedValueOnce(result([receipts[0]], { cursorAvailable: false }));
  render(await request({ after: `remittances.${otherReceipt.remittanceId}`, receipt: id(1) }));
  expect(screen.getByRole("heading", { name: "REM-001" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Remittance history" })).toHaveAttribute("href", path);
});

test("rejects a mismatched receipt projection", async () => {
  rpc.mockResolvedValueOnce(result([receipts[1]]));
  render(await request({ receipt: id(1) }));
  expect(screen.getByText("Remittance history unavailable")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "REM-002" })).not.toBeInTheDocument();
});

test("uses the original demo remittance only without configured data", async () => {
  activeOrganization.mockResolvedValue(null);
  const previewProperty = { propertyId: "e2000000-0000-4000-8000-000000000001" };
  const previewOwner = "d1000000-0000-4000-8000-000000000001";
  await expect(request(previewProperty, previewOwner)).rejects.toThrow("NOT_FOUND");
  config.mockReturnValue(null);
  await expect(request(previewProperty)).rejects.toThrow("NOT_FOUND");
  render(await request(previewProperty, previewOwner));
  expect(screen.getByText("1 recorded remittance")).toBeVisible();
  expect(screen.getByRole("link", { name: "REM-EXAMPLE00001" })).toBeVisible();
  expect(rpc).not.toHaveBeenCalled();
});
