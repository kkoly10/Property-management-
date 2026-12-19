import { beforeEach, describe, expect, it, vi } from "vitest";
import { issueAgreementAction, issueApplicationAgreementAction, signAgreementAction } from "./actions";

const dependencies = vi.hoisted(() => ({
  session: vi.fn(), read: vi.fn(), rpc: vi.fn(), signingRpc: vi.fn(), fastMail: vi.fn(), revalidate: vi.fn(), getClaims: vi.fn(),
}));
vi.mock("@/lib/data/rental-agreements", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/rental-agreements")>(), getAgreementSession: dependencies.session, getRentalAgreement: dependencies.read,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: dependencies.signingRpc }) }));
vi.mock("@/lib/data/signatures", () => ({ resolveEsignConsent: () => ({ version: "test-disclosure" }) }));
vi.mock("@/lib/notifications/rental-fast-mail", () => ({ scheduleCriticalRentalMail: dependencies.fastMail }));
vi.mock("next/cache", () => ({ revalidatePath: dependencies.revalidate }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1", "user-agent": "FixtureBrowser/1.0" }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const agreementId = "10000000-0000-4000-8000-000000000003";
const unitId = "10000000-0000-4000-8000-000000000004";
const versionId = "10000000-0000-4000-8000-000000000005";
const outsiderId = "10000000-0000-4000-8000-000000000006";
const applicationId = "10000000-0000-4000-8000-000000000007";
const setupId = "10000000-0000-4000-8000-000000000008";

const session = { mode: "ready", organizationId, user: { id: actorId },
  supabase: { rpc: dependencies.rpc, auth: { getClaims: dependencies.getClaims } } };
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

describe("final agreement signature", () => {
  const sha256 = "a".repeat(64);
  const participant = { ...session, organizationId: null };
  const agreement = { agreementId, sourceVersionId: versionId, myCapacity: "lessee" };
  const ready = { mode: "ready", agreement, organizationId: null, actorId };
  const receipt = { agreementId, sourceVersionId: versionId, actorId, capacity: "lessee", status: "executed",
    signedAt: "2026-12-11T13:30:00Z", replayed: true };
  function form() {
    const fields = new FormData();
    for (const [name, value] of Object.entries({ surface: "participant", expectedActorId: actorId, agreementId,
      versionId, sha256, signerName: "Fixture Renter", consentVersion: "test-disclosure", reviewed: "on", consented: "on", intent: "on" })) {
      fields.set(name, value);
    }
    return fields;
  }

  beforeEach(() => {
    dependencies.session.mockResolvedValue(participant);
    dependencies.read.mockResolvedValue(ready);
  });

  it("uses the same command and accepts its exact actor-bound replay after the final signature executed", async () => {
    dependencies.signingRpc.mockRejectedValueOnce(new TypeError("Response interrupted"))
      .mockResolvedValueOnce({ data: receipt, error: null });
    const exact = form();
    expect(await signAgreementAction(null, exact)).toEqual({ status: "uncertain" });
    expect(dependencies.revalidate).not.toHaveBeenCalled();
    dependencies.read.mockResolvedValue({ ...ready, agreement: { ...agreement, status: "executed", iSigned: true } });
    expect(await signAgreementAction(null, exact)).toMatchObject({ status: "success", agreementId, sourceVersionId: versionId, actorId, replayed: true });
    const args = { p_verified_actor_id: actorId, p_agreement_id: agreementId, p_source_version_id: versionId,
      p_source_sha256: sha256, p_signed_name: "Fixture Renter", p_consent_version: "test-disclosure", p_agreed: true, p_intent_confirmed: true,
      p_ip_address: "203.0.113.7", p_user_agent: "FixtureBrowser/1.0" };
    expect(dependencies.signingRpc.mock.calls).toEqual([["sign_rental_agreement", args], ["sign_rental_agreement", args]]);
    expect(dependencies.revalidate).toHaveBeenCalledWith(`/documents/agreements/${agreementId}`);
    expect(dependencies.getClaims).not.toHaveBeenCalled();
  });

  it("rejects a changed session actor or disclosure before using the signing command", async () => {
    dependencies.session.mockResolvedValueOnce({ ...participant, user: { id: outsiderId } });
    expect(await signAgreementAction(null, form())).toMatchObject({ status: "error", message: expect.stringContaining("current session") });
    const old = form();
    old.set("consentVersion", "older-disclosure");
    expect(await signAgreementAction(null, old)).toMatchObject({ status: "error", message: expect.stringContaining("disclosure changed") });
    expect(dependencies.signingRpc).not.toHaveBeenCalled();
  });

  it("treats a different receipt or an uncertain database result as unconfirmed", async () => {
    dependencies.signingRpc.mockResolvedValueOnce({ data: { ...receipt, actorId: outsiderId }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "08007", message: "transaction resolution unknown" } });
    expect(await signAgreementAction(null, form())).toEqual({ status: "uncertain" });
    expect(await signAgreementAction(null, form())).toEqual({ status: "uncertain" });
    expect(dependencies.revalidate).not.toHaveBeenCalled();
  });

  describe("landlord assurance", () => {
    const claims = { sub: actorId, role: "authenticated", aal: "aal2" };
    const landlordAgreement = { ...agreement, myCapacity: "landlord" };

    beforeEach(() => {
      dependencies.session.mockResolvedValue(session);
      dependencies.read.mockResolvedValue({ ...ready, organizationId, agreement: landlordAgreement });
    });

    function landlordForm() {
      const fields = form();
      fields.set("surface", "operator");
      fields.set("organizationId", organizationId);
      return fields;
    }

    it("accepts verified AAL2 for the authenticated landlord", async () => {
      dependencies.getClaims.mockResolvedValue({ data: { claims }, error: null });
      dependencies.signingRpc.mockResolvedValue({ data: { ...receipt, capacity: "landlord" }, error: null });

      expect(await signAgreementAction(null, landlordForm())).toMatchObject({ status: "success", actorId });
      expect(dependencies.signingRpc).toHaveBeenCalledExactlyOnceWith("sign_rental_agreement",
        expect.objectContaining({ p_verified_actor_id: actorId, p_agreement_id: agreementId }));
    });

    it.each([
      ["the actor has AAL1", { data: { claims: { ...claims, aal: "aal1" } }, error: null }],
      ["the claims identify a different actor", { data: { claims: { ...claims, sub: outsiderId } }, error: null }],
      ["the claim verifier rejects the session", { data: null, error: { status: 401 } }],
    ])("requires MFA when %s", async (_reason, result) => {
      dependencies.getClaims.mockResolvedValue(result);

      expect(await signAgreementAction(null, landlordForm())).toMatchObject({
        status: "error", message: expect.stringContaining("Verify with your authenticator"),
      });
      expect(dependencies.signingRpc).not.toHaveBeenCalled();
    });
  });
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

describe("standalone renters invited without an account", () => {
  const jobIds = ["8d000000-0000-4000-8000-00000000008d", "8e000000-0000-4000-8000-00000000008e"];
  function form() {
    const payload = new FormData();
    for (const [name, value] of Object.entries({ organizationId, expectedActorId: actorId, agreementId, versionId,
      validDays: "9", authority: "on", unitId, emails: "new@example.test\nsecond-new@example.test" })) payload.set(name, value);
    return payload;
  }

  it("sends each new invitation at once, and never again on a replayed receipt", async () => {
    dependencies.rpc.mockResolvedValueOnce({ data: { agreementId, status: "open", replayed: false, invitationJobIds: jobIds }, error: null })
      .mockResolvedValueOnce({ data: { agreementId, status: "open", replayed: true }, error: null });
    expect(await issueAgreementAction(form())).toEqual({ status: "success", agreementId });
    expect(dependencies.fastMail.mock.calls).toEqual(jobIds.map((jobId) => ["job", jobId]));
    expect(await issueAgreementAction(form())).toEqual({ status: "success", agreementId });
    expect(dependencies.fastMail).toHaveBeenCalledTimes(2);
  });

  it("explains an address that cannot be matched to one person and the landlord's own address", async () => {
    dependencies.rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "AGREEMENT_SIGNERS_UNAVAILABLE" } })
      .mockResolvedValueOnce({ data: null, error: { code: "22023", message: "INVALID_AGREEMENT_PARTIES" } });
    expect(await issueAgreementAction(form())).toMatchObject({ status: "error", message: expect.stringContaining("more than one Crecy account") });
    expect(await issueAgreementAction(form())).toMatchObject({ status: "error", message: expect.stringContaining("Your own address") });
  });
});
