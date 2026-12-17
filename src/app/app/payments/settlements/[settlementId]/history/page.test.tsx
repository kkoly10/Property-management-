import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SettlementResolutionHistoryPage from "./page";

const { active, rpc } = vi.hoisted(() => ({ active: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: active }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));

const id = (number: number) => `87000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const organizationId = id(101);
const settlementId = id(102);
const path = `/app/payments/settlements/${settlementId}/history`;
const records = Array.from({ length: 23 }, (_, index) => ({
  exceptionId: id(23 - index), exceptionType: "amount_mismatch", status: index === 22 ? "waived" : "resolved",
  expectedMinor: 10000, actualMinor: index === 22 ? 0 : 9999, currencyCode: "USD", resolvedAt: "2026-12-10T15:00:00Z",
  privateNote: "Private fixture evidence", resolvedBy: id(103),
}));
const first = { reference: "SET-EXACT", reconciliationStatus: "unreconciled", items: records.slice(0, 20), nextId: id(4) };

function request(after?: string | string[], batch = settlementId) {
  return SettlementResolutionHistoryPage({ params: Promise.resolve({ settlementId: batch }), searchParams: Promise.resolve({ after }) });
}

beforeEach(() => {
  active.mockReset().mockResolvedValue(organizationId);
  rpc.mockReset().mockResolvedValue({ data: first, error: null });
});
afterEach(cleanup);

it("recovers older terminal outcomes for the exact batch while preserving its unreconciled status", async () => {
  const current = render(await request());
  expect(screen.getByText("SET-EXACT")).toBeVisible();
  expect(screen.getByText("unreconciled")).toBeVisible();
  const list = within(screen.getByRole("list", { name: "Recorded exception resolutions" }));
  expect(list.getAllByRole("listitem")).toHaveLength(20);
  expect(list.queryByText("Waived")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}?view=settlement-resolutions&after=settlement-resolutions.${id(4)}`);
  current.unmount();

  rpc.mockResolvedValueOnce({ data: { ...first, items: records.slice(20), nextId: null }, error: null });
  render(await request(`settlement-resolutions.${id(4)}`));
  expect(rpc).toHaveBeenLastCalledWith("get_settlement_resolution_history", {
    p_organization_id: organizationId, p_settlement_id: settlementId, p_after_id: id(4), p_limit: 20,
  });
  const older = within(screen.getByRole("list", { name: "Recorded exception resolutions" }));
  const waived = within(older.getAllByRole("listitem").at(-1)!);
  expect(waived.getByText("Waived")).toBeVisible();
  expect(waived.getByText("Recorded $0.00")).toBeVisible();
  expect(waived.getByText(/Dec 10, 2026/)).toHaveAttribute("datetime", "2026-12-10T15:00:00Z");
  expect(screen.queryByText("Private fixture evidence")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /resolve|waive/i })).not.toBeInTheDocument();
});

it("rejects a foreign cursor without rendering records and offers the exact batch reset", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "INVALID_SETTLEMENT_RESOLUTION_HISTORY_CURSOR" } });
  render(await request(`settlement-resolutions.${id(99)}`));
  expect(screen.getByText("Resolution page unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("list", { name: "Recorded exception resolutions" })).not.toBeInTheDocument();
});

it("does not display a settlement without a current authorized workspace and batch", async () => {
  active.mockResolvedValueOnce(null);
  await expect(request()).rejects.toThrow("NOT_FOUND");
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ data: null, error: null });
  await expect(request(undefined, id(99))).rejects.toThrow("NOT_FOUND");
  rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "ORGANIZATION_SCOPE_DENIED" } });
  await expect(request()).rejects.toThrow("NOT_FOUND");
});
