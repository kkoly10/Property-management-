import { beforeEach, expect, it, vi } from "vitest";
import { getRentalAgreement, getRentalApplicationAgreementSources, getStandaloneAgreementIssueOptionsPage,
  listOperatorRentalAgreements, listParticipantRentalAgreements } from "./rental-agreements";

const bindings = vi.hoisted(() => ({ activeOrganization: vi.fn(), getUser: vi.fn(), getAssurance: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: bindings.activeOrganization }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ configured: true }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: bindings.getUser, mfa: { getAuthenticatorAssuranceLevel: bindings.getAssurance } }, rpc: bindings.rpc }),
}));

const organizationId = "10000000-0000-4000-8000-000000000001";
const agreementId = "10000000-0000-4000-8000-000000000002";
const afterId = "10000000-0000-4000-8000-000000000003";
const input = { view: "open", afterId } as const;
const agreement = {
  agreementId, sourceVersionId: "10000000-0000-4000-8000-000000000004", sourceSha256: "a".repeat(64),
  title: "Synthetic agreement", propertyLabel: "Fixture property", unitLabel: "A",
  issuedAt: "2026-12-01T11:00:00.000001Z", expiresAt: "2026-12-11T11:00:00Z",
  status: "open", requiredCount: 2, signedCount: 0, myCapacity: null, iSigned: false,
};
const result = { organizationId, view: "open", openTotal: 120, historyTotal: 200, items: [agreement], nextId: agreementId };

beforeEach(() => {
  vi.resetAllMocks();
  bindings.activeOrganization.mockResolvedValue(organizationId);
  bindings.getUser.mockResolvedValue({ data: { user: { id: "verified-session" } }, error: null });
});

it("uses the selected operator workspace and retains both exact totals and the next key", async () => {
  bindings.rpc.mockResolvedValueOnce({ data: result, error: null });
  expect(await listOperatorRentalAgreements(input)).toEqual({
    mode: "ready", organizationId, actorId: "verified-session", agreements: [agreement], queue: result,
  });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_rental_agreement_page", {
    p_organization_id: organizationId, p_view: "open", p_after_agreement_id: afterId,
  });
});

it("falls back only when the paged RPC is missing from the schema cache, with no exact totals", async () => {
  bindings.rpc.mockResolvedValueOnce({ error: { code: "PGRST202" } })
    .mockResolvedValueOnce({ data: [agreement], error: null });
  expect(await listOperatorRentalAgreements(input)).toEqual({
    mode: "ready", organizationId, actorId: "verified-session", agreements: [agreement], queue: null,
  });
  expect(bindings.rpc).toHaveBeenLastCalledWith("list_rental_agreements", { p_organization_id: organizationId });

  bindings.rpc.mockClear().mockResolvedValueOnce({ error: { code: "42501" } });
  expect(await listOperatorRentalAgreements(input)).toEqual({ mode: "error" });
  expect(bindings.rpc).toHaveBeenCalledTimes(1);
});

it("reports an unavailable cursor and rejects mismatched workspace or cursor responses", async () => {
  bindings.rpc.mockResolvedValueOnce({ error: { code: "P0002", message: "AGREEMENT_QUEUE_CURSOR_UNAVAILABLE" } })
    .mockResolvedValueOnce({ data: { ...result, organizationId: afterId }, error: null })
    .mockResolvedValueOnce({ data: { ...result, nextId: afterId }, error: null });
  expect(await listOperatorRentalAgreements(input)).toEqual({ mode: "cursorUnavailable" });
  expect(await listOperatorRentalAgreements(input)).toEqual({ mode: "error" });
  expect(await listOperatorRentalAgreements(input)).toEqual({ mode: "error" });
  expect(bindings.rpc.mock.calls.map(([name]) => name)).toEqual(Array(3).fill("get_operator_rental_agreement_page"));
});

it("does not load an operator queue without a selected workspace", async () => {
  bindings.activeOrganization.mockResolvedValueOnce(null);
  expect(await listOperatorRentalAgreements(input)).toEqual({ mode: "noWorkspace" });
  expect(bindings.rpc).not.toHaveBeenCalled();
});

it("reads only the exact authorized signing request during operator recovery", async () => {
  bindings.rpc.mockResolvedValueOnce({ data: agreement })
    .mockResolvedValueOnce({ data: { ...agreement, agreementId: afterId } })
    .mockResolvedValueOnce({ error: { code: "42501" } });
  expect(await getRentalAgreement("operator", agreementId)).toEqual({ mode: "ready", organizationId, actorId: "verified-session", agreement });
  expect(await getRentalAgreement("operator", agreementId)).toEqual({ mode: "error" });
  expect(await getRentalAgreement("operator", agreementId)).toEqual({ mode: "missing" });
  expect(bindings.rpc.mock.calls).toEqual(Array(3).fill(["get_rental_agreement", {
    p_agreement_id: agreementId, p_organization_id: organizationId,
  }]));
});

const namedAgreement = { ...agreement, myCapacity: "lessee", status: "executed", iSigned: true, signedCount: 2 };
const namedPage = { items: [namedAgreement], nextId: agreementId };

it("pages the verified participant's exact named agreements without workspace selection", async () => {
  bindings.rpc.mockResolvedValueOnce({ data: namedPage });
  expect(await listParticipantRentalAgreements(afterId)).toEqual({
    mode: "ready", organizationId: null, agreements: [namedAgreement], page: namedPage,
  });
  expect(bindings.activeOrganization).not.toHaveBeenCalled();
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_participant_rental_agreement_page", { p_after_agreement_id: afterId });
});

it("uses the prior RPC only for a missing first-page reader and supplies no total", async () => {
  bindings.rpc.mockResolvedValueOnce({ error: { code: "PGRST202" } }).mockResolvedValueOnce({ data: [namedAgreement] });
  expect(await listParticipantRentalAgreements(null)).toEqual({
    mode: "ready", organizationId: null, agreements: [namedAgreement], page: null,
  });
  expect(bindings.rpc.mock.calls).toEqual([
    ["get_participant_rental_agreement_page", { p_after_agreement_id: null }], ["list_rental_agreements", { p_organization_id: null }],
  ]);

  bindings.rpc.mockClear().mockResolvedValueOnce({ error: { code: "PGRST202" } });
  expect(await listParticipantRentalAgreements(afterId)).toEqual({ mode: "cursorUnavailable" });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_participant_rental_agreement_page", { p_after_agreement_id: afterId });
});

it("does not replace a scoped cursor denial, verification denial, or malformed page with a broader read", async () => {
  bindings.rpc.mockResolvedValueOnce({ error: { code: "P0002", message: "AGREEMENT_QUEUE_CURSOR_UNAVAILABLE" } })
    .mockResolvedValueOnce({ error: { code: "42501", message: "AGREEMENT_FORBIDDEN" } })
    .mockResolvedValueOnce({ data: { ...namedPage, nextId: afterId } })
    .mockResolvedValueOnce({ data: { ...namedPage, items: [agreement] } });
  expect(await listParticipantRentalAgreements(afterId)).toEqual({ mode: "cursorUnavailable" });
  expect(await listParticipantRentalAgreements(null)).toEqual({ mode: "error" });
  expect(await listParticipantRentalAgreements(null)).toEqual({ mode: "error" });
  expect(await listParticipantRentalAgreements(null)).toEqual({ mode: "error" });
  expect(bindings.rpc.mock.calls.map(([name]) => name)).toEqual(Array(4).fill("get_participant_rental_agreement_page"));
});

const propertyId = "10000000-0000-4000-8000-000000000011";
const unitId = "10000000-0000-4000-8000-000000000012";
const documentId = "10000000-0000-4000-8000-000000000013";
const versionId = "10000000-0000-4000-8000-000000000014";
const documentInput = { kind: "documents", propertyId, unitId, selectedId: versionId } as const;
const document = { id: versionId, documentId, propertyId, unitId: null, title: "Property agreement", version: 2, filename: "agreement.pdf" };
const documentPage = { items: [], total: 0, nextId: null, selected: document, invalidCursor: true, scopeUnavailable: false };

it("preserves the exact application PDF locator and tolerates its absence during rolling deployment", async () => {
  const applicationId = "10000000-0000-4000-8000-000000000015";
  const unit = { id: unitId, code: "A", propertyId, property: "Fixture property" };
  const legacyDocument = { ...document, documentId: undefined };
  bindings.getAssurance.mockResolvedValue({ data: { currentLevel: "aal2" } });
  bindings.rpc.mockResolvedValueOnce({ data: { unit, documents: [document] } })
    .mockResolvedValueOnce({ data: { unit, documents: [legacyDocument] } });

  expect(await getRentalApplicationAgreementSources(organizationId, applicationId, unitId)).toEqual({
    units: [unit], documents: [document], mfaVerified: true,
  });
  expect(bindings.rpc).toHaveBeenLastCalledWith("get_rental_application_agreement_sources", {
    p_organization_id: organizationId, p_application_id: applicationId,
  });
  expect(await getRentalApplicationAgreementSources(organizationId, applicationId, unitId)).toEqual({
    units: [unit], documents: [legacyDocument], mfaVerified: true,
  });
});

it("preserves a property-wide exact PDF independently of the current search and cursor", async () => {
  bindings.rpc.mockResolvedValueOnce({ data: documentPage, error: null });
  const options = await getStandaloneAgreementIssueOptionsPage(organizationId, { ...documentInput, afterId, query: "  rental  " });
  expect(options).toEqual({ mode: "ready", ...documentPage });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_standalone_agreement_issue_options_page", {
    p_organization_id: organizationId, p_kind: "documents", p_property_id: propertyId, p_unit_id: unitId,
    p_query: "rental", p_after_id: afterId, p_selected_id: versionId, p_limit: 25,
  });
});

it("does not fetch another workspace and distinguishes verified-owner MFA from scope denial", async () => {
  expect(await getStandaloneAgreementIssueOptionsPage(propertyId, documentInput)).toEqual({ mode: "workspaceChanged" });
  expect(bindings.rpc).not.toHaveBeenCalled();
  bindings.rpc.mockResolvedValueOnce({ error: { code: "42501", message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ error: { code: "42501", message: "AGREEMENT_ISSUE_FORBIDDEN" } });
  expect(await getStandaloneAgreementIssueOptionsPage(organizationId, documentInput)).toEqual({ mode: "mfaRequired" });
  expect(await getStandaloneAgreementIssueOptionsPage(organizationId, documentInput)).toEqual({ mode: "forbidden" });
});

it("rejects mismatched selected versions, foreign units and cursors from an invalid response", async () => {
  bindings.rpc.mockResolvedValueOnce({ data: { ...documentPage, selected: { ...document, id: afterId } }, error: null })
    .mockResolvedValueOnce({ data: { ...documentPage, selected: { ...document, unitId: afterId } }, error: null })
    .mockResolvedValueOnce({ data: { ...documentPage, nextId: versionId }, error: null });
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(await getStandaloneAgreementIssueOptionsPage(organizationId, documentInput)).toEqual({ mode: "error", requestId: expect.any(String) });
  }
});
