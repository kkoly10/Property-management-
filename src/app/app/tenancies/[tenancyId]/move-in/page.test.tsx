import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MoveInPage from "./page";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn(), assurance: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc: mocks.rpc, auth: { mfa: { getAuthenticatorAssuranceLevel: mocks.assurance } } }),
}));
vi.mock("@/app/app/documents/document-upload-form", () => ({ DocumentUploadForm: () => null }));
vi.mock("./imported-agreement-form", () => ({ FileImportedAgreementForm: () => null }));
vi.mock("./move-in-form", () => ({ MoveInForm: () => null }));
vi.mock("./reservation-release-form", () => ({ ReservationReleaseForm: () => <button>Release reservation</button> }));

const tenancyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const moveIn = {
  tenancyId, status: "scheduled", localToday: "2026-12-04", startOn: "2026-12-05", endOn: null,
  canManage: true, version: 0, state: "unplanned", plannedOn: null, handedOverOn: null,
  keysTransferred: null, conditionReference: null, events: [],
};
const showPage = async (release: object) => {
  mocks.rpc.mockImplementation(async (name: string) => ({
    data: name === "get_tenancy_move_in" ? moveIn : name === "get_tenancy_reservation_release" ? release : null,
  }));
  render(await MoveInPage({ params: Promise.resolve({ tenancyId }) }));
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.assurance.mockResolvedValue({ data: { currentLevel: "aal2" } });
});
afterEach(cleanup);

it("shows only the exact financial blocker categories and scoped review links", async () => {
  await showPage({
    canRelease: false, releasedAt: null, evidenceReference: null,
    financialBlockers: ["charges", "payments", "ledger_entries", "deposit_records"],
  });
  const review = within(screen.getByRole("region", { name: "Financial review required" }));
  expect(review.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Charge records", "Payment records", "Ledger entries", "External deposit records",
  ]);
  const closeout = `/app/tenancies/${tenancyId}/closeout`;
  expect(review.getByRole("link", { name: "Review tenancy accounting" })).toHaveAttribute("href", closeout + "#tenancy-accounting");
  expect(review.getByRole("link", { name: "Review security deposit" })).toHaveAttribute("href", closeout + "#tenancy-deposit");
  expect(screen.queryByRole("button", { name: "Release reservation" })).toBeNull();
  expect(mocks.assurance).not.toHaveBeenCalled();
});

it("keeps the unfunded release action MFA-gated", async () => {
  mocks.assurance.mockResolvedValue({ data: { currentLevel: "aal1" } });
  await showPage({ canRelease: true, releasedAt: null, evidenceReference: null });
  expect(screen.getByRole("link", { name: "Verify with MFA" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Release reservation" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Financial review required" })).toBeNull();
});

it("preserves the recorded release receipt when there is no blocker projection", async () => {
  await showPage({ canRelease: false, releasedAt: "2026-12-04T18:00:00Z", evidenceReference: "Approved cancellation 42" });
  expect(screen.getByRole("heading", { name: "Reservation released" })).toBeVisible();
  expect(screen.getByText("Cancellation record Approved cancellation 42")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Financial review required" })).toBeNull();
});
