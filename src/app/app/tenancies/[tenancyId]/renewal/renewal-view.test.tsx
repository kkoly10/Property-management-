import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  renewalExpectedActorHeader, renewalOperationReceiptHeader, renewalRejectionHeader, type RenewalDocumentPage, type TenancyRenewal,
} from "@/lib/validation/tenancy-renewal";
import { RenewalView } from "./renewal-view";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const actorId = "10000000-0000-4000-8000-000000000001";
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
  renewals: [],
};
const signedScheduled: TenancyRenewal = {
  ...signedTerm, canSchedule: false, renewals: [{
    id: renewalId, state: "scheduled", startOn: "2026-12-07", endOn: "2027-04-30", firstChargeOn: "2026-12-07",
    priorStart: "2026-08-03", priorEnd: "2026-12-06", amendedRent: { amountMinor: "137500", approvalRevision },
    signedDocument: { documentId, versionId },
  }],
};

const initialDocumentPage: RenewalDocumentPage = {
  items: [{ id: versionId, documentId, label: "Reviewed renewal · version 2" }], total: 1,
  nextId: null, selected: null, invalidCursor: false, scopeUnavailable: false,
};

function TestRenewalView(props: Omit<ComponentProps<typeof RenewalView>, "initialDocumentPage">) {
  return <RenewalView {...props} initialDocumentPage={initialDocumentPage} />;
}

const receiptFor = (body: object) => (_url: string, request: RequestInit) =>
  Response.json(body, { headers: { [renewalOperationReceiptHeader]: JSON.parse(String(request.body)).operationKey } });
const refused = (body: object, status: number) =>
  Response.json(body, { status, headers: { [renewalRejectionHeader]: "true" } });

afterEach(() => {
  cleanup();
  refresh.mockClear();
  vi.unstubAllGlobals();
});

it("lets an MFA-verified owner review and submit the already signed amount", async () => {
  const fetchRenewal = vi.fn().mockImplementation(receiptFor({
    tenancyId, renewalId, leaseId: null, state: "scheduled", startOn: "2026-12-07", endOn: "2027-04-30",
    amendedRent: { amountMinor: "137500", approvalRevision },
  }));
  vi.stubGlobal("fetch", fetchRenewal);
  render(<TestRenewalView actorId={actorId} record={signedTerm} organizationId={organizationId} />);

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

it("requires fresh confirmation after changing renewal mode, rent, or end date", async () => {
  const fetchRenewal = vi.fn().mockImplementation(receiptFor({
    tenancyId, renewalId, leaseId: null, state: "scheduled", startOn: "2026-12-07", endOn: "2027-05-31",
    amendedRent: { amountMinor: "140000", approvalRevision },
  }));
  vi.stubGlobal("fetch", fetchRenewal);
  const { container } = render(<TestRenewalView actorId={actorId} record={signedTerm} organizationId={organizationId} />);
  const end = screen.getByLabelText("Renewed term ends");
  fireEvent.change(end, { target: { value: "2027-04-30" } });
  fireEvent.change(screen.getByLabelText("Signed renewal PDF"), { target: { value: versionId } });
  fireEvent.click(screen.getByLabelText(/I confirm this signed renewal keeps the same household/));

  fireEvent.click(screen.getByLabelText("Record a different rent from the signed renewal"));
  const confirm = screen.getByLabelText(/I reviewed the externally signed renewal/);
  expect(confirm).not.toBeChecked();
  const amount = screen.getByLabelText("New signed rent (USD)");
  fireEvent.change(amount, { target: { value: "1375.00" } });
  fireEvent.click(confirm);
  fireEvent.change(amount, { target: { value: "1400.00" } });
  expect(confirm).not.toBeChecked();
  fireEvent.click(confirm);
  fireEvent.change(end, { target: { value: "2027-05-31" } });
  expect(confirm).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Schedule renewal" })).toBeDisabled();
  fireEvent.submit(container.querySelector("form")!);
  expect(fetchRenewal).not.toHaveBeenCalled();

  expect(amount).toHaveValue("1400.00");
  expect(end).toHaveValue("2027-05-31");
  expect(screen.getByLabelText("Signed renewal PDF")).toHaveValue(versionId);
  fireEvent.click(confirm);
  fireEvent.click(screen.getByRole("button", { name: "Schedule renewal" }));
  expect(await screen.findByText("Renewal scheduled.", { exact: true })).toBeVisible();
  expect(JSON.parse(fetchRenewal.mock.calls[0][1].body)).toMatchObject({ priorLeaseId: currentLeaseId, endOn: "2027-05-31",
    documentVersionId: versionId, confirmed: true, amendedRent: { amountMinor: 140000, expectedRevision: revision } });
});

it.each([
  ["review revision", { rentChange: { revision: approvalRevision, mfaVerified: true } }],
  ["property-local start", { renewalStart: "2026-12-08" }],
  ["first charge date", { firstContinuingChargeOn: "2026-12-14" }],
  ["current shown amount", { rentMinor: "130000" }],
] as const)("clears confirmation when the %s changes while preserving the existing draft", (_field, change) => {
  const { rerender } = render(<TestRenewalView actorId={actorId} record={signedTerm} organizationId={organizationId} />);
  fireEvent.change(screen.getByLabelText("Renewed term ends"), { target: { value: "2027-04-30" } });
  fireEvent.change(screen.getByLabelText("Signed renewal PDF"), { target: { value: versionId } });
  fireEvent.click(screen.getByLabelText("Record a different rent from the signed renewal"));
  fireEvent.change(screen.getByLabelText("New signed rent (USD)"), { target: { value: "1375.00" } });
  const confirmation = screen.getByLabelText(/I reviewed the externally signed renewal/);
  fireEvent.click(confirmation);

  rerender(<TestRenewalView actorId={actorId} record={{ ...signedTerm }} organizationId={organizationId} />);
  expect(confirmation).toBeChecked();
  rerender(<TestRenewalView actorId={actorId} record={{ ...signedTerm, ...change }} organizationId={organizationId} />);
  expect(confirmation).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Schedule renewal" })).toBeDisabled();
  expect(screen.getByLabelText("Signed renewal PDF")).toHaveValue(versionId);
  expect(screen.getByLabelText("Renewed term ends")).toHaveValue("2027-04-30");
  expect(screen.getByLabelText("New signed rent (USD)")).toHaveValue("1375.00");

  rerender(<TestRenewalView actorId={actorId} record={signedTerm} organizationId={organizationId} />);
  expect(confirmation).not.toBeChecked();
});

it("declines to send dates that differ from the reviewed form even without an input change event", () => {
  const fetchRenewal = vi.fn();
  vi.stubGlobal("fetch", fetchRenewal);
  const { container } = render(<TestRenewalView actorId={actorId} record={signedTerm} organizationId={organizationId} />);
  const end = screen.getByLabelText<HTMLInputElement>("Renewed term ends");
  fireEvent.change(end, { target: { value: "2027-04-30" } });
  fireEvent.change(screen.getByLabelText("Signed renewal PDF"), { target: { value: versionId } });
  const confirmation = screen.getByLabelText(/I confirm this signed renewal keeps the same household/);
  fireEvent.click(confirmation);
  expect(confirmation).toBeChecked();

  end.value = "2027-05-31";
  fireEvent.submit(container.querySelector("form")!);
  expect(fetchRenewal).not.toHaveBeenCalled();
  expect(confirmation).not.toBeChecked();
});

it("refreshes unavailable PDF choices and requires a new review without dropping the draft dates and rent", async () => {
  const replacementVersionId = "80000000-0000-4000-8000-000000000008";
  const fetchRenewal = vi.fn()
    .mockResolvedValueOnce(refused({ code: "RENEWAL_SOURCE_CHANGED", error: "Choose a current clean PDF and confirm your review again." }, 422))
    .mockResolvedValueOnce(Response.json({ ...initialDocumentPage,
      items: [{ id: replacementVersionId, documentId, label: "Renewal · version 3" }],
    }))
    .mockImplementationOnce(receiptFor({
      tenancyId, renewalId, leaseId: null, state: "scheduled", startOn: "2026-12-07", endOn: "2027-04-30",
      amendedRent: { amountMinor: "137500", approvalRevision },
    }));
  vi.stubGlobal("fetch", fetchRenewal);
  render(<TestRenewalView actorId={actorId} record={signedTerm} organizationId={organizationId} />);

  fireEvent.change(screen.getByLabelText("Renewed term ends"), { target: { value: "2027-04-30" } });
  fireEvent.change(screen.getByLabelText("Signed renewal PDF"), { target: { value: versionId } });
  fireEvent.click(screen.getByLabelText("Record a different rent from the signed renewal"));
  fireEvent.change(screen.getByLabelText("New signed rent (USD)"), { target: { value: "1375.00" } });
  fireEvent.click(screen.getByLabelText(/I reviewed the externally signed renewal/));
  fireEvent.click(screen.getByRole("button", { name: "Schedule renewal" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Choose a current clean PDF and confirm your review again.");
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.queryByRole("link", { name: "Download selected renewal PDF" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open documents" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Refresh scanned PDFs" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry same request" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Refresh scanned PDFs" }));
  expect(await screen.findByRole("option", { name: "Renewal · version 3" })).toBeInTheDocument();
  expect(fetchRenewal.mock.calls[1]).toEqual([`/api/v1/tenancies/${tenancyId}/renewal/documents?organizationId=${organizationId}&query=`,
    expect.objectContaining({ headers: { [renewalExpectedActorHeader]: actorId }, cache: "no-store" })]);
  expect(screen.getByLabelText("Renewed term ends")).toHaveValue("2027-04-30");
  expect(screen.getByLabelText("New signed rent (USD)")).toHaveValue("1375.00");
  expect(screen.getByLabelText("Signed renewal PDF")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Signed renewal PDF"), { target: { value: replacementVersionId } });
  expect(screen.getByRole("link", { name: "Download selected renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${replacementVersionId}`);
  expect(screen.getByLabelText(/I reviewed the externally signed renewal/)).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Schedule renewal" })).toBeDisabled();

  fireEvent.click(screen.getByLabelText(/I reviewed the externally signed renewal/));
  fireEvent.click(screen.getByRole("button", { name: "Schedule renewal" }));
  expect(await screen.findByText("Renewal scheduled.", { exact: true })).toBeVisible();
  const [first, second] = [0, 2].map((index) => JSON.parse(fetchRenewal.mock.calls[index][1].body));
  expect(first.documentVersionId).toBe(versionId);
  expect(second).toMatchObject({ documentVersionId: replacementVersionId, endOn: "2027-04-30", confirmed: true,
    amendedRent: { amountMinor: 137500, expectedRevision: revision } });
  expect(second.operationKey).not.toBe(first.operationKey);
});

it("shows the pinned scheduled evidence and requires the property-local date", () => {
  const { rerender } = render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={signedScheduled} />);
  expect(screen.getByText(/Signed rent \$1,375.00/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply dated renewal" })).toBeNull();
  expect(screen.getByText(/Apply the recorded rent change on 2026-12-07/)).toBeVisible();

  rerender(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled, localToday: "2026-12-07" }} />);
  expect(screen.getByText("The reviewed effective date is today in the property's local time.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Apply dated renewal" })).toBeEnabled();
});

it.each([
  { tenancyStatus: "active", localToday: "2026-12-08", message: /effective date of 2026-12-07 has passed/ },
  { tenancyStatus: "notice_given", localToday: "2026-12-07", message: /tenancy status changed/ },
  { tenancyStatus: "closed", localToday: "2026-12-07", message: /tenancy is closed/ },
] as const)("explains the blocked scheduled change for $tenancyStatus on $localToday", ({ tenancyStatus, localToday, message }) => {
  render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled, tenancyStatus, localToday }} />);
  expect(screen.getByText(message)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply dated renewal" })).not.toBeInTheDocument();
  expect(screen.getByText("Cancel the scheduled record to release its reserved PDF.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Cancel scheduled renewal" })).toBeEnabled();
});

it("keeps signed apply and cancellation behind the exact owner MFA gate", () => {
  const { rerender } = render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled,
    localToday: "2026-12-07", rentChange: { revision: null, mfaVerified: false },
  }} />);
  expect(screen.queryByRole("button", { name: "Apply dated renewal" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancel scheduled renewal" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Verify with MFA to update this signed rent change" })).toBeVisible();

  rerender(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled, localToday: "2026-12-08", rentChange: null }} />);
  expect(screen.queryByRole("button", { name: "Cancel scheduled renewal" })).not.toBeInTheDocument();
  expect(screen.queryByText("Cancel the scheduled record to release its reserved PDF.")).not.toBeInTheDocument();
});

it("keeps the unavailable scheduled pin and permits only the existing exact cancellation", async () => {
  const approved = signedScheduled.renewals[0];
  const fetchRenewal = vi.fn()
    .mockResolvedValueOnce(refused({ code: "RENEWAL_PIN_UNAVAILABLE", error: "Cancel the scheduled renewal before reviewing a current clean PDF." }, 422))
    .mockImplementationOnce(receiptFor({
      tenancyId, renewalId, leaseId: null, state: "canceled", startOn: approved.startOn, endOn: approved.endOn, amendedRent: approved.amendedRent,
    }));
  vi.stubGlobal("fetch", fetchRenewal);
  render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled, localToday: approved.startOn }} />);

  fireEvent.click(screen.getByRole("button", { name: "Apply dated renewal" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Cancel the scheduled renewal before reviewing a current clean PDF.");
  expect(screen.getByRole("button", { name: "Apply dated renewal" })).toBeDisabled();
  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.queryByLabelText("Signed renewal PDF")).not.toBeInTheDocument();

  const cancel = screen.getByRole("button", { name: "Cancel scheduled renewal" });
  expect(cancel).toBeEnabled();
  fireEvent.click(cancel);
  expect(await screen.findByRole("status")).toHaveTextContent("Scheduled renewal canceled.");
  expect(JSON.parse(fetchRenewal.mock.calls[1][1].body)).toEqual({
    organizationId, action: "cancel", renewalId, approvalRevision, operationKey: expect.any(String),
  });
});

it("submits the exact signed renewal approval when canceling and retains the canceled history", async () => {
  const record = { ...signedScheduled, localToday: "2026-12-08" };
  const approved = signedScheduled.renewals[0];
  const fetchRenewal = vi.fn().mockImplementation(receiptFor({
    tenancyId, renewalId, leaseId: null, state: "canceled", startOn: approved.startOn, endOn: approved.endOn,
    amendedRent: approved.amendedRent,
  }));
  vi.stubGlobal("fetch", fetchRenewal);
  const { rerender } = render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={record} />);

  fireEvent.click(screen.getByRole("button", { name: "Cancel scheduled renewal" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Scheduled renewal canceled.");
  expect(fetchRenewal).toHaveBeenCalledOnce();
  expect(JSON.parse(fetchRenewal.mock.calls[0][1].body)).toEqual({
    organizationId, action: "cancel", renewalId, approvalRevision, operationKey: expect.any(String),
  });

  rerender(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...record, renewals: [{ ...approved, state: "canceled" }] }} />);
  expect(screen.getByText("Renewal history")).toBeVisible();
  expect(screen.getByText("canceled", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.queryByRole("button", { name: "Cancel scheduled renewal" })).not.toBeInTheDocument();
});

it("opens exact effective evidence only when the historical read includes it", () => {
  const effective = { ...signedScheduled.renewals[0], state: "effective" as const };
  const { rerender } = render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled, renewals: [effective] }} />);
  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);

  rerender(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled, canManage: false,
    renewals: [{ ...effective, signedDocument: null }], rentChange: null }} />);
  expect(screen.getByText("effective", { exact: true })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Download reviewed renewal PDF" })).toBeNull();
});

it.each(["scheduled", "effective", "canceled"] as const)("links the exact reviewed PDF for a %s same-rate renewal", (state) => {
  const sameRate = { ...signedScheduled.renewals[0], state, amendedRent: undefined };
  render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled, renewals: [sameRate] }} />);

  expect(screen.getByRole("link", { name: "Download reviewed renewal PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.queryByText(/Signed rent \$1,375\.00/)).not.toBeInTheDocument();
});

const effectiveReceipt = {
  tenancyId, renewalId, leaseId: documentId, state: "effective", startOn: "2026-12-07", endOn: "2027-04-30",
  amendedRent: { amountMinor: "137500", approvalRevision },
};

it("holds exact signed apply after a lost response and a later MFA refusal until the original receipt arrives", async () => {
  const fetchRenewal = vi.fn()
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce(refused({ code: "MFA_REQUIRED", error: "Verify with your authenticator." }, 403))
    .mockImplementationOnce(receiptFor(effectiveReceipt));
  vi.stubGlobal("fetch", fetchRenewal);
  const record = { ...signedScheduled, localToday: "2026-12-07" };
  const { rerender } = render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={record} />);
  fireEvent.click(screen.getByRole("button", { name: "Apply dated renewal" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The result could not be confirmed.");
  const retry = screen.getByRole("button", { name: "Retry same request" });
  expect(retry).toBeEnabled();
  await waitFor(() => expect(retry).toHaveFocus());
  expect(screen.getByRole("link", { name: /Check recorded renewal/ })).toHaveAttribute("href",
    `/app/tenancies/${tenancyId}/renewal#scheduled-renewal-${renewalId}`);
  expect(screen.getByRole("link", { name: /Check recorded renewal/ })).toHaveAttribute("target", "_blank");
  expect(screen.getByRole("button", { name: "Cancel scheduled renewal" })).toBeDisabled();
  expect(fetchRenewal.mock.calls[0][1].headers[renewalExpectedActorHeader]).toBe(actorId);

  fireEvent.click(retry);
  expect(await screen.findByRole("alert")).toHaveTextContent("The latest retry was rejected. Verify with your authenticator.");
  expect(screen.getByRole("link", { name: /Verify with MFA \(opens/ })).toHaveAttribute("target", "_blank");
  expect(screen.queryByRole("button", { name: "Reload renewal" })).not.toBeInTheDocument();
  rerender(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{
    ...record, renewals: [{ ...record.renewals[0], state: "effective" }],
  }} />);
  expect(screen.getByText("effective", { exact: true }).closest("li")).toHaveAttribute("id", `scheduled-renewal-${renewalId}`);
  expect(retry).toBeEnabled();

  fireEvent.click(retry);
  expect(await screen.findByRole("status")).toHaveTextContent("Renewal effective.");
  expect(fetchRenewal.mock.calls).toEqual(Array(3).fill(fetchRenewal.mock.calls[0]));
  expect(refresh).toHaveBeenCalledOnce();
});

it.each([
  ["operation key", effectiveReceipt, false],
  ["approval", { ...effectiveReceipt, amendedRent: { ...effectiveReceipt.amendedRent, approvalRevision: revision } }, true],
  ["amount", { ...effectiveReceipt, amendedRent: { ...effectiveReceipt.amendedRent, amountMinor: "140000" } }, true],
  ["start date", { ...effectiveReceipt, startOn: "2026-12-06" }, true],
  ["end date", { ...effectiveReceipt, endOn: "2027-05-31" }, true],
  ["lease", { ...effectiveReceipt, leaseId: null }, true],
  ["renewal", { ...effectiveReceipt, renewalId: currentLeaseId }, true],
])("keeps a different %s in a successful response unconfirmed", async (_field, body, correctKey) => {
  const fetchRenewal = vi.fn().mockImplementation(correctKey ? receiptFor(body)
    : () => Response.json(body, { headers: { [renewalOperationReceiptHeader]: currentLeaseId } }));
  vi.stubGlobal("fetch", fetchRenewal);
  render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={{ ...signedScheduled, localToday: "2026-12-07" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Apply dated renewal" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The result could not be confirmed.");
  expect(screen.getByRole("button", { name: "Retry same request" })).toBeEnabled();
  expect(refresh).not.toHaveBeenCalled();
});

it("does not replay an attempt after its actor changes", async () => {
  const fetchRenewal = vi.fn().mockRejectedValue(new TypeError("Connection lost"));
  vi.stubGlobal("fetch", fetchRenewal);
  const record = { ...signedScheduled, localToday: "2026-12-07" };
  const { rerender } = render(<TestRenewalView actorId={actorId} organizationId={organizationId} record={record} />);
  fireEvent.click(screen.getByRole("button", { name: "Apply dated renewal" }));
  await screen.findByRole("alert");
  rerender(<TestRenewalView actorId={documentId} organizationId={organizationId} record={record} />);
  expect(screen.queryByRole("button", { name: "Retry same request" })).not.toBeInTheDocument();
  expect(screen.getByText("Reopen the renewal with the original operator account.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Apply dated renewal" })).toBeDisabled();
  expect(fetchRenewal).toHaveBeenCalledOnce();
});
