import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceClosureDisputeBlockersPage from "./page";

const { readBlockers } = vi.hoisted(() => ({ readBlockers: vi.fn() }));
vi.mock("@/lib/data/workspace-closure-disputes", () => ({ getWorkspaceClosureDisputeBlockers: readBlockers }));

const [disputeId, paymentId, cursor] = Array.from({ length: 3 }, (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const path = "/settings/organization-closure/disputes";
afterEach(() => { cleanup(); readBlockers.mockReset(); });

it("links the exact dispute on its authorized payment and reports the independent total", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 26, nextId: null, items: [{
    disputeId, paymentId, paymentReference: "PAY-SYNTHETIC", status: "warning_under_review", openedAt: "2026-12-09T12:00:00Z",
  }] });
  render(await WorkspaceClosureDisputeBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(cursor, false);
  expect(screen.getByRole("heading", { name: "PAY-SYNTHETIC" })).toBeVisible();
  expect(screen.getByText("Showing 1 of 26 open disputes")).toBeVisible();
  expect(screen.getByText(/Warning under review/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Review dispute history" })).toHaveAttribute("href", `/app/payments/${paymentId}#payment-dispute-${disputeId}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});

it("retains the exact cursor when asking for MFA and renders no payment links", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "mfa" });
  render(await WorkspaceClosureDisputeBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href",
    `/settings/security/mfa?returnTo=${encodeURIComponent(`${path}?after=${cursor}`)}`);
  expect(screen.queryByRole("link", { name: "Review dispute history" })).not.toBeInTheDocument();
});

it("offers explicit recovery from a malformed cursor instead of substituting the first page", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "cursor_unavailable" });
  render(await WorkspaceClosureDisputeBlockersPage({ searchParams: Promise.resolve({ after: ["invalid", cursor] }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(null, true);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("link", { name: "Review dispute history" })).not.toBeInTheDocument();
});
