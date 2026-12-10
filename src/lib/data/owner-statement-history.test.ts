import { beforeEach, expect, it, vi } from "vitest";
import { getOwnerPortalStatementHistory } from "./owner-statement-history";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const firstId = "10000000-0000-4000-8000-000000000001";
const row = {
  statementSnapshotId: firstId,
  ownerName: "Fixture owner",
  propertyName: "Fixture building",
  periodStart: "2026-10-01",
  periodEnd: "2026-10-31",
  finalizedAt: "2026-11-01T16:00:00.123456+00:00",
  versionNumber: 2,
  currencyCode: "USD",
  netOwnerPositionMinor: 0,
};

beforeEach(() => rpc.mockReset());

it("projects an exact owner snapshot and preserves zero net position", async () => {
  rpc.mockResolvedValue({ data: { items: [{ ...row, privateLedgerId: "omit" }], nextId: null }, error: null });
  await expect(getOwnerPortalStatementHistory(null)).resolves.toEqual({ mode: "ready", items: [row], nextId: null });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_owner_portal_statement_history", { p_after_snapshot_id: null, p_limit: 20 });
});

it("keeps the authorized page continuation bound to its last snapshot", async () => {
  const items = Array.from({ length: 20 }, (_, index) => ({
    ...row, statementSnapshotId: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  }));
  const nextId = items.at(-1)!.statementSnapshotId;
  rpc.mockResolvedValue({ data: { items, nextId }, error: null });
  await expect(getOwnerPortalStatementHistory(firstId)).resolves.toEqual({ mode: "ready", items, nextId });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_owner_portal_statement_history", { p_after_snapshot_id: firstId, p_limit: 20 });
});

it("makes an invalid or no longer accessible cursor unavailable", async () => {
  rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "INVALID_OWNER_PORTAL_STATEMENT_CURSOR" } });
  await expect(getOwnerPortalStatementHistory(firstId)).resolves.toEqual({ mode: "cursorUnavailable" });
});

it("reports an invalid next page as unavailable without displaying an incomplete result", async () => {
  rpc.mockResolvedValue({ data: { items: [row], nextId: firstId }, error: null });
  await expect(getOwnerPortalStatementHistory(null)).resolves.toEqual({ mode: "unavailable" });
});
