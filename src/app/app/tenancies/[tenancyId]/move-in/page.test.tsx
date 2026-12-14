import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MoveInPage from "./page";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn(), assurance: vi.fn(), getUser: vi.fn(),
  from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc: mocks.rpc, from: mocks.from,
    auth: { getUser: mocks.getUser, mfa: { getAuthenticatorAssuranceLevel: mocks.assurance } } }),
}));
vi.mock("@/app/app/documents/document-upload-form", () => ({ DocumentUploadForm: () => null }));
vi.mock("./imported-agreement-form", () => ({ FileImportedAgreementForm: () => null }));
vi.mock("./move-in-form", () => ({ MoveInForm: ({ mode, actorId }: { mode: string; actorId: string }) =>
  <button data-actor={actorId}>{mode === "plan" ? "Plan handover" : "Record a no-show"}</button> }));
vi.mock("./handover-form", () => ({ MoveInHandoverForm: ({ actorId, locale }: { actorId: string; locale: string }) =>
  <button data-actor={actorId} data-locale={locale}>Confirm keys and condition</button> }));
vi.mock("./reservation-release-form", () => ({ ReservationReleaseForm: ({ actorId }: { actorId: string }) => <button data-actor={actorId}>Release reservation</button> }));

const tenancyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const unitId = "30000000-0000-4000-8000-000000000003";
const versionId = "40000000-0000-4000-8000-000000000004";
const documentId = "50000000-0000-4000-8000-000000000005";
const otherVersionId = "60000000-0000-4000-8000-000000000006";
const filedAgreement = { unitId, versionId, choices: [], total: 0, nextId: null, selected: null };
const noRelease = { canRelease: false, releasedAt: null, evidenceReference: null };
const moveIn = {
  tenancyId, status: "scheduled", localToday: "2026-12-04", startOn: "2026-12-05", endOn: null,
  canManage: true, version: 0, state: "unplanned", plannedOn: null, handedOverOn: null,
  keysTransferred: null, conditionReference: null, events: [],
};
const recordedHandover = {
  ...moveIn, startOn: "2026-12-01", version: 2, state: "handed_over", handedOverOn: "2026-12-02",
  keysTransferred: 2, conditionReference: "Recorded checklist 42", events: [{ action: "handover", date: "2026-12-02", version: 2 }],
};
const showPage = async (release: object, imported: object | null = null, record: object = moveIn, lang?: string) => {
  mocks.rpc.mockImplementation(async (name: string) => ({
    data: name === "get_tenancy_move_in" ? record : name === "get_tenancy_reservation_release" ? release : imported,
  }));
  render(await MoveInPage({ params: Promise.resolve({ tenancyId }), searchParams: Promise.resolve({ agreementVersion: otherVersionId, lang }) }));
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.assurance.mockResolvedValue({ data: { currentLevel: "aal2" } });
  mocks.getUser.mockResolvedValue({ data: { user: { id: documentId } }, error: null });
  const query = { select: mocks.select, eq: mocks.eq, maybeSingle: mocks.maybeSingle };
  mocks.from.mockReturnValue(query);
  mocks.select.mockReturnValue(query);
  mocks.eq.mockReturnValue(query);
});
afterEach(cleanup);

it("binds a permitted handover form to the verified actor and exact readback section", async () => {
  await showPage(noRelease, null, { ...moveIn, status: "active", startOn: moveIn.localToday });
  expect(mocks.getUser).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Confirm keys and condition" })).toHaveAttribute("data-actor", documentId);
  expect(screen.getByRole("heading", { name: "Physical handover" }).closest("section")).toHaveAttribute("id", "physical-handover");
});

it("keeps the record visible without exposing a handover form when actor verification fails", async () => {
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: { message: "Session unavailable" } });
  await showPage(noRelease, null, { ...moveIn, status: "active", startOn: moveIn.localToday });
  expect(screen.getByText("No handover recorded", { exact: true })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("The signed-in account could not be verified.");
  expect(screen.queryByRole("button", { name: "Confirm keys and condition" })).toBeNull();
});

it("shows an ended scheduling window alongside the exact recorded handover and history", async () => {
  mocks.maybeSingle.mockResolvedValue({ data: { document_id: documentId } });
  await showPage(noRelease, filedAgreement, { ...recordedHandover, endOn: "2026-12-03" });
  const status = within(screen.getByRole("heading", { name: "Physical handover" }).closest("section")!);
  expect(status.getByText("Scheduled start window ended", { exact: true })).toBeVisible();
  expect(status.getByText(/The recorded end date was 2026-12-03/)).toBeVisible();
  expect(status.getByText("Handover confirmed", { exact: true })).toBeVisible();
  expect(status.getByText("Actual handover 2026-12-02", { exact: true })).toBeVisible();
  expect(status.getByText("Recorded checklist 42", { exact: true })).toBeVisible();
  expect(status.queryByText(/can start this tenancy|next scheduler run/)).toBeNull();
  expect(screen.getByRole("link", { name: "Older handover activity" }))
    .toHaveAttribute("href", `/app/tenancies/${tenancyId}/move-in/history?before=${tenancyId}.2`);
  expect(screen.getByRole("link", { name: "Download filed signed PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.queryByRole("button", { name: "Release reservation" })).toBeNull();
});

it("keeps an expired unhanded reservation's authorized records and release path", async () => {
  await showPage({ ...noRelease, canRelease: true }, { ...filedAgreement, versionId: null }, {
    ...moveIn, state: "planned", startOn: "2026-12-01", endOn: "2026-12-03", plannedOn: "2026-12-02",
  });
  expect(screen.getByText("Scheduled start window ended", { exact: true })).toBeVisible();
  expect(screen.getByText("File the signed lease for the recorded household.", { exact: true })).toBeVisible();
  expect(screen.queryByText(/before this tenancy can start/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Plan handover" })).toBeNull();
  expect(screen.getByRole("button", { name: "Record a no-show" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirm keys and condition" })).toHaveAttribute("data-actor", documentId);
  expect(screen.getByRole("button", { name: "Release reservation" })).toHaveAttribute("data-actor", documentId);
});

it.each([moveIn.localToday, null])("preserves the scheduling state through the property-local end date %s", async (endOn) => {
  await showPage(noRelease, null, { ...recordedHandover, endOn });
  expect(screen.getByText("Scheduled", { exact: true })).toBeVisible();
  expect(screen.getByText(/The scheduler can start this tenancy while it is eligible/)).toBeVisible();
  expect(screen.queryByText("Scheduled start window ended", { exact: true })).toBeNull();
});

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

it("binds an MFA-verified reservation release form to the current actor", async () => {
  await showPage({ canRelease: true, releasedAt: null, evidenceReference: null });
  expect(mocks.getUser).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Release reservation" })).toHaveAttribute("data-actor", documentId);
});

it("keeps the release form unavailable when the actor cannot be verified", async () => {
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: { message: "Session unavailable" } });
  await showPage({ canRelease: true, releasedAt: null, evidenceReference: null });
  expect(screen.getByRole("alert")).toHaveTextContent("The signed-in account could not be verified.");
  expect(screen.queryByRole("button", { name: "Release reservation" })).toBeNull();
});

it("preserves the recorded release receipt when there is no blocker projection", async () => {
  await showPage({ canRelease: false, releasedAt: "2026-12-04T18:00:00Z", evidenceReference: "Approved cancellation 42" });
  expect(screen.getByRole("heading", { name: "Reservation released" }).closest("section")).toHaveAttribute("id", "reservation-release");
  expect(screen.getByText("Cancellation record Approved cancellation 42")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Financial review required" })).toBeNull();
});

it("reopens only the clean filed version for the exact imported tenancy", async () => {
  mocks.maybeSingle.mockResolvedValue({ data: { document_id: documentId } });
  await showPage(noRelease, filedAgreement);

  expect(screen.getByRole("link", { name: "Download filed signed PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith("document_versions");
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith("document_id,documents!document_versions_document_id_fkey!inner(id)");
  expect(mocks.eq.mock.calls).toEqual([
    ["organization_id", organizationId], ["id", versionId], ["upload_status", "clean"],
    ["mime_type", "application/pdf"], ["storage_bucket", "private-documents"], ["documents.organization_id", organizationId],
    ["documents.tenancy_id", tenancyId], ["documents.unit_id", unitId],
  ]);
});

it("shows the filing receipt without offering an alternate version when the filed PDF is unavailable", async () => {
  mocks.maybeSingle.mockResolvedValue({ data: null });
  await showPage(noRelease, filedAgreement);

  expect(screen.getByText("The exact signed PDF version is filed on this tenancy.")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("The filed copy is currently unavailable to download.");
  expect(screen.queryByRole("link", { name: "Download filed signed PDF" })).not.toBeInTheDocument();
  expect(mocks.from).toHaveBeenCalledOnce();
});

it("does not look up a document from the URL without scoped filed evidence", async () => {
  await showPage(noRelease);

  expect(screen.queryByRole("heading", { name: "Signed agreement for this import" })).not.toBeInTheDocument();
  expect(mocks.from).not.toHaveBeenCalled();
});

it.each([32, 25])("shows an older activity link only for history beyond the 25 recent events, version %s", async (version) => {
  const events = Array.from({ length: 25 }, (_, index) => ({ action: "plan", date: "2026-12-05", version: version - index }));
  await showPage(noRelease, null, { ...moveIn, status: "closed", version, events });

  expect(screen.getAllByRole("listitem")).toHaveLength(25);
  const older = screen.queryByRole("link", { name: "Older handover activity" });
  if (version === 32) expect(older).toHaveAttribute("href", `/app/tenancies/${tenancyId}/move-in/history?before=${tenancyId}.8`);
  else expect(older).not.toBeInTheDocument();
});

it("separates a Spanish started tenancy from its unrecorded physical handover", async () => {
  await showPage(noRelease, null, { ...moveIn, status: "active", startOn: moveIn.localToday }, "es-MX");
  expect(screen.getByRole("heading", { name: "Entrega de llaves" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  const physical = within(screen.getByRole("heading", { name: "Entrega física de la vivienda" }).closest("section")!);
  expect(physical.getByText("Iniciada", { exact: true })).toBeVisible();
  expect(physical.getByText("No se ha registrado la entrega", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirm keys and condition" })).toHaveAttribute("data-actor", documentId);
  expect(screen.getByRole("button", { name: "Confirm keys and condition" })).toHaveAttribute("data-locale", "es-MX");
});

it("shows a Spanish scheduled tenancy without offering to confirm keys before its local start", async () => {
  await showPage(noRelease, null, moveIn, "es-MX");
  expect(screen.getByText("Programada", { exact: true })).toBeVisible();
  expect(screen.getByText("No se ha registrado la entrega", { exact: true })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Confirm keys and condition" })).toBeNull();
  expect(mocks.getUser).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Plan handover" })).toHaveAttribute("data-actor", documentId);
});

it("keeps plan and no-show unavailable until the scheduled tenancy actor is verified", async () => {
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: { message: "Session unavailable" } });
  await showPage(noRelease, null, { ...moveIn, startOn: moveIn.localToday, plannedOn: moveIn.localToday, state: "planned" });
  expect(mocks.getUser).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert")).toHaveTextContent("The signed-in account could not be verified.");
  expect(screen.queryByRole("button", { name: "Plan handover" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Record a no-show" })).not.toBeInTheDocument();
});
