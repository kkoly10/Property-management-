import { beforeEach, describe, expect, it, vi } from "vitest";
import { issueAgreementAction, issueApplicationAgreementAction } from "./actions";

const dependencies = vi.hoisted(() => ({ session: vi.fn(), rpc: vi.fn(), fastMail: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/data/rental-agreements", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/rental-agreements")>(), getAgreementSession: dependencies.session,
}));
vi.mock("@/lib/data/signatures", () => ({ resolveEsignConsent: () => ({ version: "test-disclosure" }) }));
vi.mock("@/lib/notifications/rental-fast-mail", () => ({ scheduleCriticalRentalMail: dependencies.fastMail }));
vi.mock("next/cache", () => ({ revalidatePath: dependencies.revalidate }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const agreementId = "10000000-0000-4000-8000-000000000003";
const unitId = "10000000-0000-4000-8000-000000000004";
const versionId = "10000000-0000-4000-8000-000000000005";
const outsiderId = "10000000-0000-4000-8000-000000000006";
const applicationId = "10000000-0000-4000-8000-000000000007";
const setupId = "10000000-0000-4000-8000-000000000008";

const session = { mode: "ready", organizationId, user: { id: actorId }, supabase: { rpc: dependencies.rpc } };
const expected = { p_organization_id: organizationId, p_agreement_id: agreementId, p_document_version_id: versionId,
  p_valid_days: 9, p_landlord_authority_confirmed: true };
const cases = [
  { name: "standalone verified-account request", issue: issueAgreementAction, rpc: "issue_rental_agreement", applicationLinked: false,
    fields: { unitId, emails: "  First@Example.test,\nSECOND@EXAMPLE.test " },
    expected: { ...expected, p_unit_id: unitId, p_lessee_emails: ["first@example.test", "second@example.test"] } },
  { name: "application-linked request", issue: issueApplicationAgreementAction, rpc: "send_rental_application_agreement", applicationLinked: true,
    fields: { applicationId, setupId, applicationVersion: "3", setupRevision: "8", termsConfirmed: "on" },
    expected: { ...expected, p_application_id: applicationId, p_setup_id: setupId, p_expected_application_version: 3,
      p_expected_setup_revision: 8, p_terms_confirmed: true } },
];

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.session.mockResolvedValue(session);
});

describe.each(cases)("$name", ({ issue, rpc, fields, expected, applicationLinked }) => {
  function form() {
    const payload = new FormData();
    for (const [name, value] of Object.entries({ organizationId, expectedActorId: actorId, agreementId, versionId,
      validDays: "9", authority: "on", ...fields })) payload.set(name, value);
    return payload;
  }

  it("validates the exact replay receipt after a lost command response and preserves canonical arguments", async () => {
    dependencies.rpc.mockRejectedValueOnce(new TypeError("Transport closed"))
      .mockResolvedValueOnce({ data: { agreementId, status: "open", replayed: true }, error: null });
    const original = form();
    expect(await issue(original)).toEqual({ status: "uncertain" });
    expect(dependencies.fastMail).not.toHaveBeenCalled();
    expect(dependencies.revalidate).not.toHaveBeenCalled();
    expect(await issue(original)).toEqual({ status: "success", agreementId });
    expect(dependencies.rpc.mock.calls).toEqual([[rpc, expected], [rpc, expected]]);
    expect(dependencies.revalidate).toHaveBeenCalledWith(`/app/agreements/${agreementId}`);
    if (applicationLinked) expect(dependencies.fastMail).toHaveBeenCalledExactlyOnceWith("agreement", agreementId);
    else expect(dependencies.fastMail).not.toHaveBeenCalled();
  });

  it("keeps malformed receipts, wrong agreement IDs, and unknown transport errors unconfirmed", async () => {
    dependencies.rpc.mockResolvedValueOnce({ data: { agreementId, status: "open" }, error: null })
      .mockResolvedValueOnce({ data: { agreementId: outsiderId, status: "open", replayed: false }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "08007", message: "transaction resolution unknown" } });
    for (let index = 0; index < 3; index++) expect(await issue(form())).toEqual({ status: "uncertain" });
    expect(dependencies.revalidate).not.toHaveBeenCalled();
    expect(dependencies.fastMail).not.toHaveBeenCalled();
  });

  it("rejects another verified actor or workspace without retrying the command", async () => {
    dependencies.session.mockResolvedValueOnce({ ...session, user: { id: outsiderId } })
      .mockResolvedValueOnce({ ...session, organizationId: outsiderId });
    for (let index = 0; index < 2; index++) expect(await issue(form())).toEqual({
      status: "error", message: expect.stringContaining("account or workspace changed"),
    });
    expect(dependencies.rpc).not.toHaveBeenCalled();
  });

  it("keeps definitive database validation and MFA refusals separate from a missing receipt", async () => {
    dependencies.rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "AGREEMENT_SOURCE_UNAVAILABLE" } })
      .mockResolvedValueOnce({ data: null, error: { code: "42501", message: "MFA_REQUIRED" } });
    expect(await issue(form())).toMatchObject({ status: "error", message: expect.stringContaining("PDF is unavailable or changed") });
    expect(await issue(form())).toMatchObject({ status: "error", message: expect.stringContaining("Verify with your authenticator") });
    expect(dependencies.revalidate).not.toHaveBeenCalled();
  });
});
