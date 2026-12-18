import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { getAgreementCertificate } from "./rental-agreements";

const bindings = vi.hoisted(() => ({ activeOrganization: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: bindings.activeOrganization }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ configured: true }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: bindings.getUser }, rpc: bindings.rpc }) }));

const organizationId = "11000000-0000-4000-8000-000000000001";
const agreementId = "11000000-0000-4000-8000-000000000002";
const pdfSha = "b".repeat(64);
const evidence = {
  schemaVersion: 1, agreementId, unitId: "11000000-0000-4000-8000-000000000003", title: "Lease", propertyLabel: "Maple", unitLabel: "102",
  sourceVersionId: "11000000-0000-4000-8000-000000000004", sourceSha256: pdfSha,
  issuedAt: "2026-12-01T15:00:00.123456+00:00", executedAt: "2026-12-02T18:30:00+00:00",
  intent: "I have read and agree to this document, and I intend my electronic signature to bind me to it.",
  signatures: [{ participantId: "11000000-0000-4000-8000-000000000005", capacity: "lessee", name: "Sam Rivera", consentVersion: "1.0.0", signedAt: "2026-12-02T18:30:00+00:00" }],
};
const source = { bucket: "private-documents", path: `organizations/${organizationId}/unit/${agreementId}/${agreementId}/lease.pdf`, filename: "lease.pdf", versionId: evidence.sourceVersionId, sha256: pdfSha };
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const artifacts = (text: string | null, digest = text === null ? null : sha(text), pdf = source) => ({ data: { source: pdf, evidenceText: text, evidenceSha256: digest }, error: null });

beforeEach(() => {
  vi.resetAllMocks();
  bindings.activeOrganization.mockResolvedValue(organizationId);
  bindings.getUser.mockResolvedValue({ data: { user: { id: "signer" } }, error: null });
});

it("shows exactly the stored record when its fingerprint checks out", async () => {
  const text = JSON.stringify(evidence);
  bindings.rpc.mockResolvedValueOnce(artifacts(text));
  const read = await getAgreementCertificate("operator", agreementId);
  expect(read).toMatchObject({ mode: "ready", certificate: { title: "Lease", evidenceSha256: sha(text), signatures: [{ name: "Sam Rivera", capacity: "lessee" }] } });
  expect(bindings.rpc).toHaveBeenCalledWith("get_rental_agreement_artifacts", { p_agreement_id: agreementId, p_organization_id: organizationId });
});

it("refuses a record that does not match its fingerprint, names another agreement, or disagrees with the PDF", async () => {
  const text = JSON.stringify(evidence);
  bindings.rpc.mockResolvedValueOnce(artifacts(text.replace("Sam Rivera", "Someone Else"), sha(text)));
  expect(await getAgreementCertificate("operator", agreementId)).toEqual({ mode: "error" });
  const other = JSON.stringify({ ...evidence, agreementId: "11000000-0000-4000-8000-000000000009" });
  bindings.rpc.mockResolvedValueOnce(artifacts(other));
  expect(await getAgreementCertificate("operator", agreementId)).toEqual({ mode: "error" });
  bindings.rpc.mockResolvedValueOnce(artifacts(text, sha(text), { ...source, sha256: "c".repeat(64) }));
  expect(await getAgreementCertificate("participant", agreementId)).toEqual({ mode: "error" });
});

it("waits for every signature, and hides agreements the account cannot see", async () => {
  bindings.rpc.mockResolvedValueOnce(artifacts(null));
  expect(await getAgreementCertificate("participant", agreementId)).toEqual({ mode: "unsigned" });
  bindings.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "AGREEMENT_SCOPE_DENIED" } });
  expect(await getAgreementCertificate("participant", agreementId)).toEqual({ mode: "missing" });
  bindings.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  expect(await getAgreementCertificate("participant", agreementId)).toEqual({ mode: "signedOut" });
});
