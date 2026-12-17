import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceClosureRefundBlockersPage from "./page";

const { readBlockers } = vi.hoisted(() => ({ readBlockers: vi.fn() }));
vi.mock("@/lib/data/workspace-closure-refunds", () => ({ getWorkspaceClosureRefundBlockers: readBlockers }));

const [refundId, paymentId, cursor] = Array.from({ length: 3 }, (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const path = "/settings/organization-closure/refunds";
afterEach(() => { cleanup(); readBlockers.mockReset(); });

it("opens the exact historical refund entry on its payment", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 26, nextId: null, items: [{
    refundId, paymentId, paymentReference: "PAY-SYNTHETIC", status: "requested", requestedAt: "2026-12-09T12:00:00Z",
  }] });
  render(await WorkspaceClosureRefundBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(cursor, false);
  expect(screen.getByRole("heading", { name: "PAY-SYNTHETIC" })).toBeVisible();
  expect(screen.getByText("Showing 1 of 26 pending refunds")).toBeVisible();
  expect(screen.getByRole("link", { name: "Review refund history" })).toHaveAttribute("href", `/app/payments/${paymentId}#payment-refund-${refundId}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});

it("renders the empty live list after the last refund reaches a terminal state", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 0, nextId: null, items: [] });
  render(await WorkspaceClosureRefundBlockersPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("No pending refunds to review.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Review refund history" })).not.toBeInTheDocument();
});
