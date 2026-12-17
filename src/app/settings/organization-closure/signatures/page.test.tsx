import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceClosurePendingSignatureBlockersPage from "./page";

const { readBlockers } = vi.hoisted(() => ({ readBlockers: vi.fn() }));
vi.mock("@/lib/data/workspace-closure-signatures", () => ({ getWorkspaceClosurePendingSignatureBlockers: readBlockers }));

const [documentId, deliveryId, cursor] = Array.from({ length: 3 },
  (_, index) => `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const path = "/settings/organization-closure/signatures";
afterEach(() => { cleanup(); readBlockers.mockReset(); });

it("opens the exact delivery from an older signature page and shows its status and expiry", async () => {
  const expiresAt = "2026-12-21T12:00:00.000Z";
  readBlockers.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 26, unavailableCount: 0, nextId: null, items: [{
    documentId, deliveryId, documentTitle: "Fixture document", versionNumber: 2,
    status: "sent", requestedAt: "2026-12-10T12:00:00.123456Z", expiresAt,
  }] });
  const view = render(await WorkspaceClosurePendingSignatureBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(cursor, false);
  expect(screen.getByRole("heading", { name: "Pending document signatures" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Fixture document" })).toBeVisible();
  expect(screen.getByText("Version 2 · Delivery sent")).toBeVisible();
  expect(screen.getByText("Showing 1 of 26 pending document signatures")).toBeVisible();
  expect(view.container.querySelector(`time[datetime="${expiresAt}"]`)).toBeVisible();
  expect(screen.getByRole("link", { name: "Review delivery status" })).toHaveAttribute("href", `/app/documents/${documentId}/deliveries?delivery=${deliveryId}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});

it("keeps pending signatures with unavailable delivery details visible as blockers", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 0, unavailableCount: 1, nextId: null, items: [] });
  render(await WorkspaceClosurePendingSignatureBlockersPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText(/1 request still blocks the intake pause/)).toBeVisible();
  expect(screen.getByText("No pending signatures with a reviewable delivery on this page.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Review delivery status" })).not.toBeInTheDocument();
});

it("preserves the exact cursor for MFA before showing delivery links", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "mfa" });
  render(await WorkspaceClosurePendingSignatureBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href",
    `/settings/security/mfa?returnTo=${encodeURIComponent(`${path}?after=${cursor}`)}`);
  expect(screen.queryByRole("link", { name: "Review delivery status" })).not.toBeInTheDocument();
});

it("recovers from repeated or malformed cursors through an explicit first-page link", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "cursor_unavailable" });
  render(await WorkspaceClosurePendingSignatureBlockersPage({ searchParams: Promise.resolve({ after: [cursor, "malformed"] }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(null, true);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("link", { name: "Review delivery status" })).not.toBeInTheDocument();
});
