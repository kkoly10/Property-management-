import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InspectionDetail } from "@/lib/tenancies/condition-inspection";
import ConditionInspectionsPage from "./page";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn(), previous: vi.fn(), selected: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } }) }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("Inspection unavailable"); },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const currentId = "30000000-0000-4000-8000-000000000003";
const previousId = "40000000-0000-4000-8000-000000000004";
const documentId = "50000000-0000-4000-8000-000000000005";
const versionId = "60000000-0000-4000-8000-000000000006";
const actorId = "70000000-0000-4000-8000-000000000007";
const path = `/app/tenancies/${tenancyId}/inspections`;
const scope = { p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: currentId };
const unavailable = "Previous finalized inspection unavailable";
const comparison = "Compare with the previous finalized inspection";
const current: InspectionDetail = {
  id: currentId, purpose: "periodic", observedOn: "2026-12-10", finalizedAt: "2026-12-10T13:24:00Z", version: 2,
  checklist: [{ label: "Current kitchen", condition: "good", notes: "Clean counters" }], notes: "Current finalized report notes",
};
const previous: InspectionDetail = {
  id: previousId, purpose: "move_in", observedOn: "2026-11-01", finalizedAt: "2026-11-01T14:10:00Z", version: 1,
  checklist: [{ label: "Earlier kitchen", condition: "worn", notes: "Minor handle wear" }], notes: "Earlier finalized report notes",
};

const openInspection = () => ConditionInspectionsPage({
  params: Promise.resolve({ tenancyId }), searchParams: Promise.resolve({ inspection: currentId }),
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId, customerPath: "self_managing" } });
  mocks.selected.mockResolvedValue({ data: current, error: null });
  mocks.previous.mockResolvedValue({ data: null, error: null });
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.rpc.mockImplementation(async (name: string, args: unknown) => {
    switch (name) {
      case "list_tenancy_condition_inspections": return { data: { canManage: true, items: [current], nextCursor: null } };
      case "get_tenancy_condition_inspection": return mocks.selected(args);
      case "get_previous_finalized_condition_inspection": return mocks.previous(args);
      case "get_condition_inspection_evidence": return { data: {
        canAttach: false, choices: [], attached: [{ documentId, versionId, title: "Current report photo", version: 2, available: true }],
      } };
      case "get_condition_inspection_delivery_options":
      case "list_condition_inspection_repairs": return { data: [] };
      case "get_condition_inspection_evidence_page": return { data: null, error: { code: "P0002" } };
      default: throw new Error(`Unexpected inspection RPC: ${name}`);
    }
  });
});
afterEach(cleanup);

function expectCurrentReportAndEvidence() {
  expect(screen.getByRole("heading", { name: "Periodic inspection" })).toBeVisible();
  expect(screen.getByText("Current finalized report notes")).toBeVisible();
  expect(screen.getByRole("link", { name: "Current report photo · version 2" })).toHaveAttribute(
    "href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`,
  );
}

it.each([
  ["a returned error", () => Promise.resolve({ data: previous, error: { code: "42501" } })],
  ["a rejected request", () => Promise.reject(new TypeError("Fixture comparison request failed"))],
  ["malformed data", () => Promise.resolve({ data: { ...previous, checklist: [] }, error: null })],
  ["an unfinalized prior report", () => Promise.resolve({ data: { ...previous, finalizedAt: null }, error: null })],
  ["the same report returned as its own prior report", () => Promise.resolve({ data: current, error: null })],
] as const)("offers an exact read-only retry after %s and keeps the current report open", async (_name, result) => {
  mocks.previous.mockImplementationOnce(result);
  render(await openInspection());

  expect(mocks.previous).toHaveBeenCalledExactlyOnceWith(scope);
  expectCurrentReportAndEvidence();
  expect(screen.getByRole("heading", { name: unavailable })).toBeVisible();
  expect(screen.queryByText(comparison)).not.toBeInTheDocument();
  expect(screen.queryByText("Earlier finalized report notes")).not.toBeInTheDocument();
  const form = screen.getByRole("button", { name: "Retry comparison" }).closest("form");
  expect(form).toHaveAttribute("method", "get");
  expect(form).toHaveAttribute("action", path);
  expect([...new FormData(form ?? undefined)]).toEqual([["inspection", currentId]]);
});

it("shows no recovery or comparison when the lookup succeeds with no prior report", async () => {
  render(await openInspection());

  expect(mocks.previous).toHaveBeenCalledExactlyOnceWith(scope);
  expectCurrentReportAndEvidence();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: unavailable })).not.toBeInTheDocument();
  expect(screen.queryByText(comparison)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Retry comparison" })).not.toBeInTheDocument();
});

it("opens a draft without looking up a previous finalized report", async () => {
  mocks.selected.mockResolvedValueOnce({ data: { ...current, finalizedAt: null }, error: null });
  render(await openInspection());

  expect(mocks.previous).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Observed date")).toHaveValue(current.observedOn);
  expect(screen.queryByText(comparison)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Retry comparison" })).not.toBeInTheDocument();
});

it("keeps the exact authorized previous report in the normal comparison", async () => {
  mocks.previous.mockResolvedValueOnce({ data: previous, error: null });
  render(await openInspection());

  expectCurrentReportAndEvidence();
  fireEvent.click(screen.getByText(comparison));
  expect(screen.getByRole("link", { name: "Move-in · 2026-11-01" })).toHaveAttribute("href", `${path}?inspection=${previousId}`);
  expect(screen.getByText("Earlier finalized report notes")).toBeVisible();
  expect(screen.queryByRole("heading", { name: unavailable })).not.toBeInTheDocument();
});
