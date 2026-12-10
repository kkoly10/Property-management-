import { beforeEach, expect, it, vi } from "vitest";
import { getAgreementIssueOptions, listOperatorRentalAgreements, listRentalAgreements } from "./rental-agreements";

const bindings = vi.hoisted(() => ({ activeOrganization: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), from: vi.fn(), assurance: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: bindings.activeOrganization }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ configured: true }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: bindings.getUser, mfa: { getAuthenticatorAssuranceLevel: bindings.assurance } },
    rpc: bindings.rpc, from: bindings.from }),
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
  expect(await listOperatorRentalAgreements(input)).toEqual({ mode: "ready", organizationId, agreements: [agreement], queue: result });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_rental_agreement_page", {
    p_organization_id: organizationId, p_view: "open", p_after_agreement_id: afterId,
  });
});

it("falls back only when the paged RPC is missing from the schema cache, with no exact totals", async () => {
  bindings.rpc.mockResolvedValueOnce({ error: { code: "PGRST202" } })
    .mockResolvedValueOnce({ data: [agreement], error: null });
  expect(await listOperatorRentalAgreements(input)).toEqual({ mode: "ready", organizationId, agreements: [agreement], queue: null });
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

it("does not load an operator queue without a selected workspace and keeps the named participant read", async () => {
  bindings.activeOrganization.mockResolvedValueOnce(null);
  expect(await listOperatorRentalAgreements(input)).toEqual({ mode: "noWorkspace" });
  expect(bindings.rpc).not.toHaveBeenCalled();
  bindings.rpc.mockResolvedValueOnce({ data: [agreement], error: null });
  expect(await listRentalAgreements("participant")).toEqual({ mode: "ready", organizationId: null, agreements: [agreement] });
  expect(bindings.rpc).toHaveBeenCalledExactlyOnceWith("list_rental_agreements", { p_organization_id: null });
});

it("provides the exact clean standalone source document and version for pre-issue review", async () => {
  const propertyId = "10000000-0000-4000-8000-000000000011";
  const unitId = "10000000-0000-4000-8000-000000000012";
  const documentId = "10000000-0000-4000-8000-000000000013";
  const versionId = "10000000-0000-4000-8000-000000000014";
  const quarantinedDocumentId = "10000000-0000-4000-8000-000000000015";
  const clean = { id: versionId, document_id: documentId, version_number: 2, original_filename: "lease.pdf",
    storage_bucket: "private-documents", upload_status: "clean", mime_type: "application/pdf" };
  const source = { id: documentId, property_id: propertyId, unit_id: unitId, title: "Unit agreement" };
  const rows = {
    properties: [{ id: propertyId, name: "Fixture property" }],
    units: [{ id: unitId, property_id: propertyId, unit_code: "101" }],
    documents: [source, { ...source, id: quarantinedDocumentId, title: "Quarantined agreement" }],
    document_versions: [
      { ...clean, id: afterId, document_id: quarantinedDocumentId, version_number: 3, upload_status: "quarantined" },
      clean,
      { ...clean, id: agreementId, document_id: quarantinedDocumentId, version_number: 1 },
    ],
  };
  bindings.from.mockImplementation((table: keyof typeof rows) => ({
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    then: (resolve: (result: { data: unknown[]; error: null }) => void) => resolve({ data: rows[table], error: null }),
  }));
  bindings.assurance.mockResolvedValueOnce({ data: { currentLevel: "aal2" }, error: null });
  const options = await getAgreementIssueOptions(organizationId);
  expect(options).toEqual({
    mfaVerified: true, units: [{ id: unitId, code: "101", propertyId, property: "Fixture property" }],
    documents: [{ id: versionId, documentId, propertyId, unitId, title: source.title, version: 2, filename: "lease.pdf" }],
  });
});
