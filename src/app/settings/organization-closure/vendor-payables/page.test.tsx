import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceClosureVendorPayableBlockersPage from "./page";

const { readBlockers } = vi.hoisted(() => ({ readBlockers: vi.fn() }));
vi.mock("@/lib/data/workspace-closure-vendor-payables", () => ({ getWorkspaceClosureVendorPayableBlockers: readBlockers }));

const [requestId, workOrderId, costTransactionId, cursor] = Array.from({ length: 4 },
  (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const path = "/settings/organization-closure/vendor-payables";
afterEach(() => { cleanup(); readBlockers.mockReset(); });

it("opens the exact work order payable and shows an independent count", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 26, nextId: null, items: [{
    requestId, workOrderId, costTransactionId, workOrderReference: "WO-SYNTHETIC", costDate: "2026-12-11",
  }] });
  render(await WorkspaceClosureVendorPayableBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(cursor, false);
  expect(screen.getByRole("heading", { name: "WO-SYNTHETIC" })).toBeVisible();
  expect(screen.getByText("Showing 1 of 26 unsettled vendor payables")).toBeVisible();
  expect(screen.getByRole("link", { name: "Review vendor payable" })).toHaveAttribute("href", `/app/maintenance/${requestId}#vendor-payable-${workOrderId}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});

it("offers owner MFA for the exact cursor and shows no payoff links first", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "mfa" });
  render(await WorkspaceClosureVendorPayableBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href",
    `/settings/security/mfa?returnTo=${encodeURIComponent(`${path}?after=${cursor}`)}`);
  expect(screen.queryByRole("link", { name: "Review vendor payable" })).not.toBeInTheDocument();
});

it("recovers with an explicit first page from a repeated or malformed cursor", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "cursor_unavailable" });
  render(await WorkspaceClosureVendorPayableBlockersPage({ searchParams: Promise.resolve({ after: [cursor, "malformed"] }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(null, true);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("link", { name: "Review vendor payable" })).not.toBeInTheDocument();
});
