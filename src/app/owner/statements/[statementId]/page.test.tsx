import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getOwnerStatementDetail } from "@/lib/data/owner-statements";
import { ownerStatementToCsv } from "@/lib/owner-statements/csv";
import OwnerStatementDetailPage from "./page";

const { config, rpc } = vi.hoisted(() => ({ config: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/owner/statements", notFound: () => { throw new Error("NOT_FOUND"); } }));

const originalId = "91000000-0000-4000-8000-000000000001";
const correctedId = "91000000-0000-4000-8000-000000000002";
const original = {
  statementSnapshotId: originalId, statementSeriesId: "91000000-0000-4000-8000-000000000003", versionNumber: 1,
  supersedesSnapshotId: null, finalizedAt: "2026-12-01T10:00:00Z", correctionReason: null, sha256Hex: "a".repeat(64),
  ownerPayableMinor: 110000, remittances: [], snapshot: {
    ownerName: "Fixture ownership", propertyName: "Fixture court", periodStart: "2026-11-01", periodEnd: "2026-11-30", currencyCode: "USD",
    incomeMinor: 55000, expenseMinor: 0, managementFeeMinor: 0, netOwnerPositionMinor: 55000,
    sourceEntryCount: 2, sourceTransactionCount: 1, lines: [],
  },
};
const corrected = {
  ...original, statementSnapshotId: correctedId, versionNumber: 2, supersedesSnapshotId: originalId,
  correctionReason: "Include the second posted rent charge", sha256Hex: "b".repeat(64),
  snapshot: { ...original.snapshot, incomeMinor: 110000, netOwnerPositionMinor: 110000 },
};
const projectedOriginal = { ...original, versionHistory: { previous: null, latest: { statementSnapshotId: correctedId, versionNumber: 2 } } };

async function open(statementId = originalId) {
  return render(await OwnerStatementDetailPage({ params: Promise.resolve({ statementId }) }));
}

beforeEach(() => {
  config.mockReset().mockReturnValue({});
  rpc.mockReset();
});
afterEach(cleanup);

it("keeps an original bookmarked statement and CSV while linking to the latest exact version", async () => {
  rpc.mockResolvedValue({ data: projectedOriginal, error: null });
  await open();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_owner_statement_detail", { p_statement_snapshot_id: originalId });
  expect(screen.getByText("Superseded · v1")).toHaveClass("text-warning");
  expect(screen.getByText(original.sha256Hex)).toBeVisible();
  expect(within(screen.getByText("Net owner position", { exact: true }).parentElement!).getByText("$550.00", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "View latest version (v2)" })).toHaveAttribute("href", `/owner/statements/${correctedId}`);
  expect(screen.getByRole("link", { name: "Download CSV" })).toHaveAttribute("href", `/api/v1/owner-statements/${originalId}/export`);
});

it("links to the verified preceding version on the corrected statement", async () => {
  rpc.mockResolvedValue({ data: { ...corrected, versionHistory: { previous: { statementSnapshotId: originalId, versionNumber: 1 }, latest: null } }, error: null });
  await open(correctedId);
  expect(screen.getByText("Corrected statement")).toBeVisible();
  expect(screen.getByText(corrected.correctionReason)).toBeVisible();
  expect(screen.getByText(corrected.sha256Hex)).toBeVisible();
  expect(screen.getByRole("link", { name: "View previous version (v1)" })).toHaveAttribute("href", `/owner/statements/${originalId}`);
  expect(screen.getByRole("link", { name: "Download CSV" })).toHaveAttribute("href", `/api/v1/owner-statements/${correctedId}/export`);
  expect(screen.queryByText("Superseded statement")).not.toBeInTheDocument();
});

it("keeps CSV bytes identical and shows no guessed link for a prior response shape", async () => {
  rpc.mockResolvedValueOnce({ data: original, error: null }).mockResolvedValueOnce({ data: projectedOriginal, error: null });
  const before = await getOwnerStatementDetail(originalId);
  const after = await getOwnerStatementDetail(originalId);
  expect(ownerStatementToCsv(after.item!)).toBe(ownerStatementToCsv(before.item!));

  rpc.mockResolvedValue({ data: corrected, error: null });
  await open(correctedId);
  expect(screen.queryByRole("link", { name: /view (previous|latest) version/i })).not.toBeInTheDocument();
  expect(screen.getByText("Finalized · v2")).toBeVisible();
});

it("preserves exact not-found behavior for a denied snapshot", async () => {
  rpc.mockResolvedValue({ data: null, error: { code: "P0002", message: "OWNER_STATEMENT_NOT_FOUND" } });
  await expect(open()).rejects.toThrow("NOT_FOUND");
});
