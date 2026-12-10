import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import OrganizationClosurePage from "./page";

const { readReadiness } = vi.hoisted(() => ({ readReadiness: vi.fn() }));
vi.mock("@/lib/data/organization-closure", () => ({ getOrganizationClosureReadiness: readReadiness }));
vi.mock("./actions", () => ({ saveWorkspaceClosureAction: vi.fn(), saveWorkspaceIntakeAction: vi.fn() }));
afterEach(cleanup);

const organizationId = "10000000-0000-4000-8000-000000000001";
const readiness = {
  organizationId,
  organizationStatus: "closing",
  checkedAt: "2026-12-04T07:00:00.000Z",
  counts: {
    pendingAgreements: 1,
    unappliedResidentPayments: 2,
    pendingSettlements: 1,
    reconciliationExceptions: 1,
    openPrivacyRequests: 3,
    privacyCasesWithHolds: 0,
  },
};

it("takes the owner from live blockers to the existing scoped review surfaces", async () => {
  readReadiness.mockResolvedValueOnce({
    state: "ready", workspaceName: "Selected workspace", readiness, review: { organizationId, case: null },
  });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({}) }));

  expect(screen.getByRole("link", { name: "Open rental agreements" })).toHaveAttribute("href", "/app/agreements?view=open");
  expect(screen.getByRole("link", { name: "Resident payments awaiting allocation" }))
    .toHaveAttribute("href", "/app/payments#allocation-review");
  for (const name of ["Pending or unreconciled settlements", "Open reconciliation exceptions"]) {
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", "/app/payments#settlement-reconciliation");
  }
  expect(screen.getByRole("link", { name: "Active privacy requests" }))
    .toHaveAttribute("href", "/settings/privacy?view=workspace&returnTo=%2Fsettings%2Forganization-closure&queue=open");
  expect(screen.queryByRole("link", { name: "Privacy cases with a recorded hold" })).not.toBeInTheDocument();
});

it("keeps the same live counts visible when the review action is unavailable", async () => {
  readReadiness.mockResolvedValueOnce({ state: "ready", workspaceName: "Selected workspace", readiness });
  render(await OrganizationClosurePage({ searchParams: Promise.resolve({}) }));

  expect(screen.getByText("Resident payments awaiting allocation")).toBeVisible();
  expect(screen.getByText("Active privacy requests")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Resident payments awaiting allocation" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Active privacy requests" })).not.toBeInTheDocument();
});
