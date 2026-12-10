import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceClosureDepositBlockersPage from "./page";

const { readBlocked } = vi.hoisted(() => ({ readBlocked: vi.fn() }));
vi.mock("@/lib/data/workspace-closure-deposits", () => ({ getWorkspaceClosureDepositBlockers: readBlocked }));
const tenancyId = "10000000-0000-4000-8000-000000000003";
const cursor = "10000000-0000-4000-8000-000000000004";
const path = "/settings/organization-closure/deposits";
afterEach(() => { cleanup(); readBlocked.mockReset(); });

it("links the exact closed tenancy and displays both reasons once", async () => {
  readBlocked.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", nextId: tenancyId, items: [{
    tenancyId, tenancyStatus: "closed", propertyName: "Riverbend", unitCode: "Unit 2", heldFunds: true, receiptShortfall: true,
  }] });
  render(await WorkspaceClosureDepositBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(readBlocked).toHaveBeenCalledExactlyOnceWith(cursor);
  expect(screen.getByRole("heading", { name: "Riverbend · Unit 2" })).toBeVisible();
  expect(screen.getByText("Closed tenancy")).toBeVisible();
  expect(screen.getByText("Recorded funds await disposition · Recorded receipts below obligation")).toBeVisible();
  expect(screen.getByRole("link", { name: "Review deposit register" })).toHaveAttribute("href", `/app/tenancies/${tenancyId}/closeout#tenancy-deposit`);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}?after=${tenancyId}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});

it("preserves the selected page through MFA and shows no deposit links first", async () => {
  readBlocked.mockResolvedValueOnce({ mode: "mfa" });
  render(await WorkspaceClosureDepositBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href",
    `/settings/security/mfa?returnTo=${encodeURIComponent(`${path}?after=${cursor}`)}`);
  expect(screen.queryByRole("link", { name: "Review deposit register" })).not.toBeInTheDocument();
});

it("returns to the first page when the referenced tenancy is unavailable", async () => {
  readBlocked.mockResolvedValueOnce({ mode: "cursor_unavailable" });
  render(await WorkspaceClosureDepositBlockersPage({ searchParams: Promise.resolve({ after: cursor }) }));
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
});
