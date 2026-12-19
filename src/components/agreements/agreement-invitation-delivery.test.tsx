import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgreementSummary } from "@/lib/data/rental-agreements";

const data = vi.hoisted(() => ({ agreement: vi.fn(), delivery: vi.fn(), filing: vi.fn() }));
vi.mock("@/lib/data/rental-agreements", () => ({
  getRentalAgreement: data.agreement, getAgreementInvitationDelivery: data.delivery,
  getAgreementFiling: data.filing, getStandaloneAgreementIssueOptionsPage: vi.fn(), listRentalAgreements: vi.fn(),
}));
vi.mock("@/lib/data/signatures", () => ({ resolveEsignConsent: () => null }));
vi.mock("./agreement-forms", () => ({
  AgreementCloseForm: () => null, AgreementFilingForm: () => null,
  AgreementIssueForm: () => null, AgreementSignatureForm: () => null,
  AgreementInvitationResendForm: ({ signer }: { signer?: { email: string } }) =>
    <button>{signer ? `Resend signing invitation to ${signer.email}` : "Resend signing invitation"}</button>,
}));

import { AgreementDetail } from "./agreement-pages";

const agreementId = "85000000-0000-4000-8000-000000000085";
const organizationId = "86000000-0000-4000-8000-000000000086";
const sourceVersionId = "88000000-0000-4000-8000-000000000088";
const unitId = "8a000000-0000-4000-8000-00000000008a";
const applicationId = "8b000000-0000-4000-8000-00000000008b";
const propertyId = "89000000-0000-4000-8000-000000000089";
const documentId = "87000000-0000-4000-8000-000000000087";
const filing = { agreementId, propertyId, unitId, documentId, tenancyId: null };
const agreement: AgreementSummary = {
  agreementId, sourceVersionId, title: "Fixture agreement", propertyLabel: "Fixture property", unitLabel: "Fixture unit",
  sourceSha256: "a".repeat(64), issuedAt: "2026-11-23T12:00:00Z", expiresAt: "2026-12-06T12:00:00Z",
  requiredCount: 2, signedCount: 0, myCapacity: "landlord", iSigned: false, applicationLinked: true, status: "open",
};

beforeEach(() => {
  vi.resetAllMocks();
  data.agreement.mockResolvedValue({ mode: "ready", organizationId, agreement });
});
afterEach(cleanup);

it.each([
  ["queued", "Queued"],
  ["accepted", "Accepted by email provider"],
  ["delivered", "Delivered to mail server"],
  ["delayed", "Delayed"],
  ["failed", "Failed"],
])("reports %s in the exact operator agreement", async (state, label) => {
  data.delivery.mockResolvedValue({ agreementId, state, reissue: null });
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(data.delivery).toHaveBeenCalledWith(organizationId, agreementId);
  expect(screen.getByText(label)).toBeVisible();
});

it("keeps the operator page usable when the rollout has no delivery projection", async () => {
  data.delivery.mockResolvedValue(null);
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(screen.getByText("Status unavailable")).toBeVisible();
  expect(screen.getByText("Awaiting signatures · 0 of 2 signed")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Resend signing invitation" })).toBeNull();
});

it("offers a deliberate recovery action only when the exact invitation is eligible", async () => {
  data.delivery.mockResolvedValue({ agreementId, state: "failed", reissue: null, resendEligible: true });
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(screen.getByRole("button", { name: "Resend signing invitation" })).toBeVisible();
});

it("shows separate status and recovery for a first-time co-lessee", async () => {
  data.delivery.mockResolvedValue({
    agreementId, state: "delivered", reissue: null, resendEligible: false,
    additional: [{ slotId: "8c000000-0000-4000-8000-00000000008c", email: "co-lessee@example.test", state: "failed", resendEligible: true }],
  });
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(screen.getByText("Primary applicant email delivery")).toBeVisible();
  expect(screen.getByText("co-lessee@example.test")).toBeVisible();
  expect(screen.getByText("Failed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Resend signing invitation to co-lessee@example.test" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Resend signing invitation" })).toBeNull();
});

it.each(["expired", "declined", "void"] as const)("links a %s invitation to its exact authorized signing setup", async (status) => {
  data.agreement.mockResolvedValue({ mode: "ready", organizationId, agreement: { ...agreement, status } });
  data.delivery.mockResolvedValue({ agreementId, state: "failed", reissue: { unitId, applicationId } });
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(screen.getByRole("link", { name: "Return to application signing" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}/applications/${applicationId}/agreement`);
  expect(screen.queryByRole("button", { name: "Resend signing invitation" })).toBeNull();
});

it("withholds the return link when the original setup is unavailable", async () => {
  data.agreement.mockResolvedValue({ mode: "ready", organizationId, agreement: { ...agreement, status: "declined" } });
  data.delivery.mockResolvedValue({ agreementId, state: "accepted", reissue: null });
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(screen.getByText("Accepted by email provider")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Return to application signing" })).toBeNull();
});

it("withholds operator delivery metadata and gives the renter an expiry recovery step", async () => {
  data.agreement.mockResolvedValue({ mode: "ready", organizationId: null,
    agreement: { ...agreement, myCapacity: "lessee", status: "expired" } });
  render(await AgreementDetail({ surface: "participant", agreementId }));
  expect(data.delivery).not.toHaveBeenCalled();
  expect(screen.queryByText("Email delivery")).toBeNull();
  expect(screen.getByText("Contact your landlord for a new signing invitation.")).toBeVisible();
});

it("carries the executed standalone agreement's exact filed version into the scoped lease wizard", async () => {
  data.agreement.mockResolvedValue({ mode: "ready", organizationId,
    agreement: { ...agreement, applicationLinked: false, status: "executed", signedCount: 2, iSigned: true } });
  data.filing.mockResolvedValue(filing);
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(data.filing).toHaveBeenCalledExactlyOnceWith(organizationId, agreementId);
  expect(screen.getByRole("link", { name: /^Continue to tenancy setup$/ })).toHaveAttribute("href",
    `/app/leases/record?propertyId=${propertyId}&unitId=${unitId}&versionId=${sourceVersionId}&agreementId=${agreementId}`);
});

it.each([
  { ...filing, documentId: null },
  { ...filing, agreementId: documentId },
])("withholds the wizard continuation before an exact executed filing is confirmed", async (record) => {
  data.agreement.mockResolvedValue({ mode: "ready", organizationId,
    agreement: { ...agreement, applicationLinked: false, status: "executed", signedCount: 2, iSigned: true } });
  data.filing.mockResolvedValue(record);
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(screen.queryByRole("link", { name: /^Continue to tenancy setup$/ })).toBeNull();
});

it.each([
  { record: { ...filing, applicationId, applicationSetupId: sourceVersionId }, label: "Continue application lease setup",
    href: `/app/rentals/${unitId}/setup?setupId=${sourceVersionId}` },
  { record: { ...filing, tenancyId: documentId }, label: "Open exact tenancy", href: `/app/tenancies/${documentId}/move-in` },
])("preserves the original direct destination for $label", async ({ record, label, href }) => {
  data.agreement.mockResolvedValue({ mode: "ready", organizationId,
    agreement: { ...agreement, status: "executed", signedCount: 2, iSigned: true } });
  data.filing.mockResolvedValue(record);
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(screen.getByRole("link", { name: (accessibleName) => accessibleName === label })).toHaveAttribute("href", href);
  expect(screen.queryByRole("link", { name: /^Continue to tenancy setup$/ })).toBeNull();
});

it("lists each renter invited by email on a standalone agreement with their own resend", async () => {
  data.agreement.mockResolvedValue({ mode: "ready", organizationId, agreement: { ...agreement, applicationLinked: false, requiredCount: 3 } });
  data.delivery.mockResolvedValue({
    agreementId, state: null, reissue: null, resendEligible: false,
    additional: [
      { slotId: "8c000000-0000-4000-8000-00000000008c", email: "new-renter@example.test", state: "delivered", resendEligible: true },
      { slotId: "8d000000-0000-4000-8000-00000000008d", email: "claimed@example.test", state: "accepted", resendEligible: false },
    ],
  });
  render(await AgreementDetail({ surface: "operator", agreementId }));
  expect(data.delivery).toHaveBeenCalledWith(organizationId, agreementId);
  expect(screen.getByRole("region", { name: "Renters invited by email" })).toBeVisible();
  expect(screen.getByText("Delivered to mail server")).toBeVisible();
  expect(screen.getByRole("button", { name: "Resend signing invitation to new-renter@example.test" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Resend signing invitation to claimed@example.test" })).toBeNull();
  expect(screen.queryByText("Primary applicant email delivery")).toBeNull();
});
