import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceClosurePendingPaymentBlockersPage from "./page";

const { readBlockers } = vi.hoisted(() => ({ readBlockers: vi.fn() }));
vi.mock("@/lib/data/workspace-closure-pending-payments", () => ({ getWorkspaceClosurePendingPaymentBlockers: readBlockers }));

const paymentId = "10000000-0000-4000-8000-000000000001";
const cursor = "10000000-0000-4000-8000-000000000002";
const path = "/settings/organization-closure/payments";
afterEach(() => { cleanup(); readBlockers.mockReset(); });

it("opens the exact older pending payment detail without claiming a receipt", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 26, nextId: null, items: [{
    paymentId, paymentReference: "PAY-SYNTHETIC-OLDER", status: "pending", createdAt: "2026-12-10T12:00:00.123456Z",
  }] });
  render(await WorkspaceClosurePendingPaymentBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(cursor, false);
  expect(screen.getByRole("heading", { name: "PAY-SYNTHETIC-OLDER" })).toBeVisible();
  expect(screen.getByText("Showing 1 of 26 pending payments")).toBeVisible();
  expect(screen.getByText(/Payment pending · Created/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Review payment" })).toHaveAttribute("href", `/app/payments/${paymentId}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});

it("preserves the valid cursor for owner MFA and renders no payment records", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "mfa" });
  render(await WorkspaceClosurePendingPaymentBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  const returnTo = encodeURIComponent(`${path}?after=${cursor}`);
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", `/settings/security/mfa?returnTo=${returnTo}`);
  expect(screen.queryByRole("link", { name: "Review payment" })).not.toBeInTheDocument();
});

it("recovers an unavailable cursor explicitly and shows no blocker link for the empty list", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "cursor_unavailable" })
    .mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 0, nextId: null, items: [] });
  const view = render(await WorkspaceClosurePendingPaymentBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(screen.getByText("This payment page is unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  view.rerender(await WorkspaceClosurePendingPaymentBlockersPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("No pending payments to review.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Review payment" })).not.toBeInTheDocument();
});
