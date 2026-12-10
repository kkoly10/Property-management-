import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import FinalizedOwnerStatementHistoryPage from "./page";

const { activeOrganization, fetchPage } = vi.hoisted(() => ({ activeOrganization: vi.fn(), fetchPage: vi.fn() }));
vi.mock("@/lib/data/finalized-owner-statements", () => ({ getFinalizedOwnerStatementPage: fetchPage }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));

const id = (value: number) => `99000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const scope = { organizationId: id(1), ownerEntityId: id(2), propertyId: id(3), accountingBookId: id(4) };
const path = `/app/owner-statements/${scope.ownerEntityId}/history?propertyId=${scope.propertyId}&bookId=${scope.accountingBookId}`;
const prior = { statementSnapshotId: id(5), periodStart: "2026-09-01", periodEnd: "2026-09-30", versionNumber: 1,
  currencyCode: "USD", netOwnerPositionMinor: 55000, superseded: true };
const corrected = { ...prior, statementSnapshotId: id(6), versionNumber: 2, netOwnerPositionMinor: 39000, superseded: false };
const zero = { ...prior, statementSnapshotId: id(7), periodStart: "2026-10-01", periodEnd: "2026-10-31",
  netOwnerPositionMinor: 0, superseded: false };
const labels = { mode: "ready", ownerName: "Fixture owner", propertyName: "Fixture property" };

function open(query: { propertyId?: string; bookId?: string; after?: string } = {}) {
  return FinalizedOwnerStatementHistoryPage({ params: Promise.resolve({ ownerEntityId: scope.ownerEntityId }),
    searchParams: Promise.resolve({ propertyId: scope.propertyId, bookId: scope.accountingBookId, ...query }) });
}

beforeEach(() => {
  activeOrganization.mockReset().mockResolvedValue(scope.organizationId);
  fetchPage.mockReset().mockResolvedValue({ ...labels, items: [zero, corrected], nextId: corrected.statementSnapshotId });
});
afterEach(cleanup);

test("lists zero-payable snapshots and pages to the exact original superseded version", async () => {
  const first = render(await open());
  expect(fetchPage).toHaveBeenCalledWith(scope, null);
  const zeroRow = screen.getByRole("link", { name: "Download statement 2026-10-01 to 2026-10-31, version 1" });
  expect(zeroRow).toHaveAttribute("href", `/api/v1/owner-statements/${zero.statementSnapshotId}/export`);
  expect(within(zeroRow.closest("li")!).getByText("$0.00")).toBeVisible();
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}&after=finalized-statements.${corrected.statementSnapshotId}`);
  first.unmount();

  fetchPage.mockResolvedValue({ ...labels, items: [prior], nextId: null });
  render(await open({ after: `finalized-statements.${corrected.statementSnapshotId}` }));
  expect(fetchPage).toHaveBeenLastCalledWith(scope, corrected.statementSnapshotId);
  expect(screen.getByText("Superseded", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Download statement 2026-09-01 to 2026-09-30, version 1" }))
    .toHaveAttribute("href", `/api/v1/owner-statements/${prior.statementSnapshotId}/export`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  expect(screen.queryByText(/Record an external remittance|Finalize immutable snapshot/)).not.toBeInTheDocument();
});

test("keeps a missing or unauthorized book and property out of the history", async () => {
  fetchPage.mockResolvedValue({ mode: "missing" });
  await expect(open({ bookId: id(8) })).rejects.toThrow("NOT_FOUND");
  await expect(open({ propertyId: id(9) })).rejects.toThrow("NOT_FOUND");
  expect(fetchPage.mock.calls.map(([requestScope]) => requestScope)).toEqual([
    { ...scope, accountingBookId: id(8) }, { ...scope, propertyId: id(9) },
  ]);
});

test("resets an out-of-scope cursor without rendering any statement", async () => {
  fetchPage.mockResolvedValue({ mode: "cursorUnavailable" });
  render(await open({ after: `finalized-statements.${id(8)}` }));
  expect(screen.getByText("Statement page unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("list", { name: "Finalized statement versions" })).not.toBeInTheDocument();
});

test("still checks read authority when a cursor is malformed", async () => {
  fetchPage.mockResolvedValue({ mode: "missing" });
  await expect(open({ after: "bad-cursor" })).rejects.toThrow("NOT_FOUND");
  expect(fetchPage).toHaveBeenCalledWith(scope, null);
});
