import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TenancyRenewal } from "@/lib/validation/tenancy-renewal";
import { RenewalView } from "./renewal-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const tenancyId = "20000000-0000-4000-8000-000000000002";
const versionId = "30000000-0000-4000-8000-000000000003";
const organizationId = "40000000-0000-4000-8000-000000000004";
const currentLeaseId = "50000000-0000-4000-8000-000000000005";
const renewalId = "60000000-0000-4000-8000-000000000006";
const documentId = "70000000-0000-4000-8000-000000000007";
const revision = "a".repeat(64);
const approvalRevision = "b".repeat(64);
const signedTerm: TenancyRenewal = {
  tenancyId, tenancyStatus: "active", householdName: "Fixture household", propertyName: "Fixture property",
  currentLeaseId, currentStart: "2026-08-03", currentEnd: "2026-12-06", renewalStart: "2026-12-07",
  localToday: "2026-12-04", rentMinor: "125000", currency: "USD", cadence: "weekly",
  firstContinuingChargeOn: "2026-12-07", canManage: true, canSchedule: true, rentChange: { revision, mfaVerified: true },
  documents: [{ id: versionId, documentId, label: "Reviewed renewal · version 2" }], renewals: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("lets an MFA-verified owner review and submit the already signed amount", async () => {
  const fetchRenewal = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    tenancyId, renewalId, leaseId: null, state: "scheduled", startOn: "2026-12-07", endOn: "2027-04-30",
    amendedRent: { amountMinor: "137500", approvalRevision },
  }), { status: 200 }));
  vi.stubGlobal("fetch", fetchRenewal);
  render(<RenewalView record={signedTerm} organizationId={organizationId} />);

  fireEvent.change(screen.getByLabelText("Renewed term ends"), { target: { value: "2027-04-30" } });
  fireEvent.change(screen.getByLabelText("Signed renewal PDF"), { target: { value: versionId } });
  expect(screen.getByRole("link", { name: "Download selected renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  fireEvent.click(screen.getByLabelText("Record a different rent from the signed renewal"));
  fireEvent.change(screen.getByLabelText("New signed rent (USD)"), { target: { value: "1375.00" } });
  fireEvent.click(screen.getByLabelText(/I reviewed the externally signed renewal/));
  fireEvent.click(screen.getByRole("button", { name: "Schedule renewal" }));
  await waitFor(() => expect(fetchRenewal).toHaveBeenCalledOnce());
  expect(JSON.parse(fetchRenewal.mock.calls[0][1].body)).toMatchObject({
    operationKey: expect.any(String), documentVersionId: versionId, firstChargeOn: "2026-12-07",
    amendedRent: { amountMinor: 137500, expectedRevision: revision },
  });
});

it("shows the pinned scheduled evidence and requires the property-local date", () => {
  render(<RenewalView organizationId={organizationId} record={{
    ...signedTerm, renewals: [{
      id: renewalId, state: "scheduled", startOn: "2026-12-07", endOn: "2027-04-30", firstChargeOn: "2026-12-07",
      priorStart: "2026-08-03", priorEnd: "2026-12-06", amendedRent: { amountMinor: "137500", approvalRevision },
      signedDocument: { documentId, versionId },
    }],
  }} />);
  expect(screen.getByText(/Signed rent \$1,375.00/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply dated renewal" })).toBeNull();
  expect(screen.getByText(/Apply the recorded rent change on 2026-12-07/)).toBeVisible();
});
