import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceClosureScheduledRenewalBlockersPage from "./page";

const { readBlockers } = vi.hoisted(() => ({ readBlockers: vi.fn() }));
vi.mock("@/lib/data/workspace-closure-renewals", () => ({ getWorkspaceClosureScheduledRenewalBlockers: readBlockers }));

const [tenancyId, renewalId, cursor] = Array.from({ length: 3 },
  (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const path = "/settings/organization-closure/renewals";
afterEach(() => { cleanup(); readBlockers.mockReset(); });

it("opens the exact tenancy renewal and shows an independent count", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", total: 26, nextId: null, items: [{
    tenancyId, renewalId, propertyName: "Fixture property", unitCode: "A", startOn: "2026-12-11", endOn: "2027-02-09",
  }] });
  render(await WorkspaceClosureScheduledRenewalBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(cursor, false);
  expect(screen.getByRole("heading", { name: "Fixture property · Unit A" })).toBeVisible();
  expect(screen.getByText("Showing 1 of 26 scheduled renewals")).toBeVisible();
  expect(screen.getByRole("link", { name: "Review scheduled renewal" })).toHaveAttribute("href", `/app/tenancies/${tenancyId}/renewal#scheduled-renewal-${renewalId}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});

it("offers owner MFA for the exact cursor and shows no renewal links first", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "mfa" });
  render(await WorkspaceClosureScheduledRenewalBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href",
    `/settings/security/mfa?returnTo=${encodeURIComponent(`${path}?after=${cursor}`)}`);
  expect(screen.queryByRole("link", { name: "Review scheduled renewal" })).not.toBeInTheDocument();
});

it("recovers with an explicit first page from a repeated or malformed cursor", async () => {
  readBlockers.mockResolvedValueOnce({ mode: "cursor_unavailable" });
  render(await WorkspaceClosureScheduledRenewalBlockersPage({ searchParams: Promise.resolve({ after: [cursor, "malformed"] }) }));
  expect(readBlockers).toHaveBeenCalledExactlyOnceWith(null, true);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("link", { name: "Review scheduled renewal" })).not.toBeInTheDocument();
});
