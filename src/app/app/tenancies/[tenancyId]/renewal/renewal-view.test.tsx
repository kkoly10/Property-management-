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
const signedScheduled: TenancyRenewal = {
  ...signedTerm, canSchedule: false, documents: [], renewals: [{
    id: renewalId, state: "scheduled", startOn: "2026-12-07", endOn: "2027-04-30", firstChargeOn: "2026-12-07",
    priorStart: "2026-08-03", priorEnd: "2026-12-06", amendedRent: { amountMinor: "137500", approvalRevision },
    signedDocument: { documentId, versionId },
  }],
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
  const { rerender } = render(<RenewalView organizationId={organizationId} record={signedScheduled} />);
  expect(screen.getByText(/Signed rent \$1,375.00/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply dated renewal" })).toBeNull();
  expect(screen.getByText(/Apply the recorded rent change on 2026-12-07/)).toBeVisible();

  rerender(<RenewalView organizationId={organizationId} record={{ ...signedScheduled, localToday: "2026-12-07" }} />);
  expect(screen.getByText("The reviewed effective date is today in the property's local time.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Apply dated renewal" })).toBeEnabled();
});

it.each([
  { tenancyStatus: "active", localToday: "2026-12-08", message: /effective date of 2026-12-07 has passed/ },
  { tenancyStatus: "notice_given", localToday: "2026-12-07", message: /tenancy status changed/ },
  { tenancyStatus: "closed", localToday: "2026-12-07", message: /tenancy is closed/ },
] as const)("explains the blocked scheduled change for $tenancyStatus on $localToday", ({ tenancyStatus, localToday, message }) => {
  render(<RenewalView organizationId={organizationId} record={{ ...signedScheduled, tenancyStatus, localToday }} />);
  expect(screen.getByText(message)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply dated renewal" })).not.toBeInTheDocument();
  expect(screen.getByText("Cancel the scheduled record to release its reserved PDF.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Cancel scheduled renewal" })).toBeEnabled();
});

it("keeps signed apply and cancellation behind the exact owner MFA gate", () => {
  const { rerender } = render(<RenewalView organizationId={organizationId} record={{ ...signedScheduled,
    localToday: "2026-12-07", rentChange: { revision: null, mfaVerified: false },
  }} />);
  expect(screen.queryByRole("button", { name: "Apply dated renewal" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancel scheduled renewal" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Verify with MFA to update this signed rent change" })).toBeVisible();

  rerender(<RenewalView organizationId={organizationId} record={{ ...signedScheduled, localToday: "2026-12-08", rentChange: null }} />);
  expect(screen.queryByRole("button", { name: "Cancel scheduled renewal" })).not.toBeInTheDocument();
  expect(screen.queryByText("Cancel the scheduled record to release its reserved PDF.")).not.toBeInTheDocument();
});

it("submits the exact signed renewal approval when canceling and retains the canceled history", async () => {
  const record = { ...signedScheduled, localToday: "2026-12-08" };
  const approved = signedScheduled.renewals[0];
  const fetchRenewal = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    tenancyId, renewalId, leaseId: null, state: "canceled", startOn: approved.startOn, endOn: approved.endOn,
    amendedRent: approved.amendedRent,
  })));
  vi.stubGlobal("fetch", fetchRenewal);
  const { rerender } = render(<RenewalView organizationId={organizationId} record={record} />);

  fireEvent.click(screen.getByRole("button", { name: "Cancel scheduled renewal" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Scheduled renewal canceled.");
  expect(fetchRenewal).toHaveBeenCalledOnce();
  expect(JSON.parse(fetchRenewal.mock.calls[0][1].body)).toEqual({
    organizationId, action: "cancel", renewalId, approvalRevision, operationKey: expect.any(String),
  });

  rerender(<RenewalView organizationId={organizationId} record={{ ...record, renewals: [{ ...approved, state: "canceled" }] }} />);
  expect(screen.getByText("Renewal history")).toBeVisible();
  expect(screen.getByText("canceled", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.queryByRole("button", { name: "Cancel scheduled renewal" })).not.toBeInTheDocument();
});

it("opens exact effective evidence only when the historical read includes it", () => {
  const effective = { ...signedScheduled.renewals[0], state: "effective" as const };
  const { rerender } = render(<RenewalView organizationId={organizationId} record={{ ...signedScheduled, renewals: [effective] }} />);
  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);

  rerender(<RenewalView organizationId={organizationId} record={{ ...signedScheduled, canManage: false,
    renewals: [{ ...effective, signedDocument: null }], rentChange: null }} />);
  expect(screen.getByText("effective", { exact: true })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Download reviewed renewal PDF" })).toBeNull();
});

it.each(["scheduled", "effective", "canceled"] as const)("links the exact reviewed PDF for a %s same-rate renewal", (state) => {
  const sameRate = { ...signedScheduled.renewals[0], state, amendedRent: undefined };
  render(<RenewalView organizationId={organizationId} record={{ ...signedScheduled, renewals: [sameRate] }} />);

  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.queryByText(/Signed rent \$1,375\.00/)).not.toBeInTheDocument();
});
