import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperatorOwnerStatementContext, OwnerRemittanceStatement } from "@/lib/data/owner-statements";
import { paymentReviewActorHeader } from "@/lib/validation/finance";
import { ownerRemittanceActorHeader } from "@/lib/validation/owner-remittances";
import { ownerPayableBelowRemittedCode } from "@/lib/validation/owner-statements";
import { OwnerRemittanceForm } from "./owner-remittance-form";
import { OwnerStatementPreparation } from "./owner-statement-preparation";
import OwnerStatementPreparationPage from "./page";

const { context, listSeries, notFound, auth, refresh } = vi.hoisted(() => ({
  context: vi.fn(), listSeries: vi.fn(), notFound: vi.fn(), auth: vi.fn(), refresh: vi.fn(),
}));
vi.mock("@/lib/data/owner-statements", () => ({
  getOperatorOwnerStatementContext: context, getOwnerRemittanceStatementSeries: listSeries,
}));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: async () => "organization" }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: auth } }) }));
vi.mock("next/navigation", () => ({ notFound, useRouter: () => ({ refresh }) }));

const actorId = "99000000-0000-4000-8000-000000000010";
const otherActorId = "99000000-0000-4000-8000-000000000011";
const remittanceId = "99000000-0000-4000-8000-000000000006";
const journalTransactionId = "99000000-0000-4000-8000-000000000007";

const older: OwnerRemittanceStatement = {
  statementSnapshotId: "99000000-0000-4000-8000-000000000001",
  statementSeriesId: "99000000-0000-4000-8000-000000000002",
  periodStart: "2026-09-01", periodEnd: "2026-09-30", versionNumber: 2,
  netOwnerPositionMinor: 55000, remittedMinor: 12525, availableToRemitMinor: 42475, finalizedAt: "2026-10-06T12:00:00Z",
};
const newest: OwnerRemittanceStatement = {
  ...older, statementSnapshotId: "99000000-0000-4000-8000-000000000003",
  statementSeriesId: "99000000-0000-4000-8000-000000000004",
  periodStart: "2026-10-01", periodEnd: "2026-10-31", versionNumber: 1,
  netOwnerPositionMinor: 0, remittedMinor: 0, availableToRemitMinor: 0, finalizedAt: "2026-11-05T12:00:00Z",
};
const owner: OperatorOwnerStatementContext = {
  organizationId: "organization", settlementOnly: true, settlementVerificationRequired: false,
  ownerEntityId: "owner", ownerName: "Synthetic owner", email: null, invitationState: "active", invitationDelivery: null,
  propertyId: "property", propertyName: "Synthetic property", accountingBookId: "book", currencyCode: "USD",
  effectiveFrom: "2025-01-01", effectiveTo: null, ownerPayableMinor: 42475, remittances: [], latestStatement: newest,
  evidenceDocuments: [{ documentId: "evidence", title: "Recorded check", originalFilename: "check.pdf" }],
};
const path = "/app/owner-statements/owner?propertyId=property";

async function open(query: { statementId?: string; after?: string } = {}) {
  render(await OwnerStatementPreparationPage({ params: Promise.resolve({ ownerEntityId: owner.ownerEntityId }),
    searchParams: Promise.resolve({ propertyId: owner.propertyId, ...query }) }));
}

beforeEach(() => {
  auth.mockReset().mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  refresh.mockReset();
  context.mockReset().mockResolvedValue({ mode: "ready", owner });
  notFound.mockReset().mockImplementation(() => { throw new Error("Not found"); });
  listSeries.mockReset().mockResolvedValue({ mode: "ready", items: [older], selected: null, nextId: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("keeps the newest default and offers the exact older payable period", async () => {
  await open();
  expect(context).toHaveBeenCalledExactlyOnceWith(owner.organizationId, owner.ownerEntityId, owner.propertyId);
  expect(screen.getByText("2026-10-01 – 2026-10-31 · v1")).toBeVisible();
  expect(within(screen.getByText("Total owner payable").parentElement!).getByText("$424.75")).toBeVisible();
  expect(screen.getByRole("link", { name: "Remittance history" })).toHaveAttribute("href", "/app/owner-statements/owner/remittances?propertyId=property");
  expect(screen.getByRole("link", { name: "Finalized statement history" })).toHaveAttribute("href", "/app/owner-statements/owner/history?propertyId=property&bookId=book");
  expect(screen.getByRole("button", { name: "Record funds paid outside Crecy" })).toBeDisabled();
  expect(screen.getByRole("link", { name: "Select statement for 2026-09-01 – 2026-09-30, version 2" }))
    .toHaveAttribute("href", `${path}&statementId=${older.statementSnapshotId}#owner-remittance`);
});

test("preserves the explicit period through restricted-workspace MFA and pagination", async () => {
  context.mockResolvedValue({ mode: "ready", owner: { ...owner, settlementVerificationRequired: true } });
  listSeries.mockResolvedValue({ mode: "ready", items: [older], selected: older, nextId: newest.statementSnapshotId });
  await open({ statementId: older.statementSnapshotId });
  expect(listSeries).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: owner.organizationId, ownerEntityId: owner.ownerEntityId, propertyId: owner.propertyId, accountingBookId: owner.accountingBookId,
  }), older.statementSnapshotId, null);
  expect(screen.getByRole("link", { name: "Verify with your authenticator" })).toHaveAttribute("href",
    `/settings/security/mfa?returnTo=${encodeURIComponent(`${path}&statementId=${older.statementSnapshotId}`)}`);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href",
    `${path}&statementId=${older.statementSnapshotId}&after=statements.${newest.statementSnapshotId}`);
  expect(screen.getByRole("button", { name: "Record funds paid outside Crecy" })).toBeDisabled();
});

test("leaves a missing or superseded selection unavailable until the operator resets it", async () => {
  await open({ statementId: "99000000-0000-4000-8000-000000000005" });
  expect(screen.getByText("Selected statement unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Use newest statement" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("button", { name: "Record funds paid outside Crecy" })).not.toBeInTheDocument();
});

test("still shows the normal newest form when the series projection is unavailable", async () => {
  listSeries.mockResolvedValue({ mode: "unavailable" });
  await open();
  expect(screen.getByText("2026-10-01 – 2026-10-31 · v1")).toBeVisible();
  expect(screen.queryByText("Selected statement unavailable")).not.toBeInTheDocument();
});

test("records against the selected version and uses its exact available amount", async () => {
  context.mockResolvedValue({ mode: "ready", owner: { ...owner, ownerPayableMinor: 82475 } });
  listSeries.mockResolvedValue({ mode: "ready", items: [older], selected: older, nextId: null });
  const request = vi.fn<(path: string, options: RequestInit) => Promise<Response>>(
    async (_path, { body }) => Response.json({ remittanceId, publicReference: "REM-FIXTURE", amountMinor: 42475, currencyCode: "USD",
      statementSnapshotId: older.statementSnapshotId, journalTransactionId, paidOn: JSON.parse(String(body)).paidOn,
      availableOwnerPayableMinor: 40000 }, { status: 201 }),
  );
  vi.stubGlobal("fetch", request);
  await open({ statementId: older.statementSnapshotId });
  expect(within(screen.getByText("Available on selected statement").parentElement!).getByText("$424.75")).toBeVisible();
  expect(within(screen.getByText("Total owner payable").parentElement!).getByText("$824.75")).toBeVisible();
  const button = screen.getByRole("button", { name: "Record funds paid outside Crecy" });
  fireEvent.change(screen.getByLabelText("Amount (USD)"), { target: { value: "424.76" } });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Amount (USD)"), { target: { value: "424.75" } });
  fireEvent.change(screen.getByLabelText("External reference"), { target: { value: "SYNTHETIC-CHECK" } });
  fireEvent.click(button);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  const [url, input] = request.mock.calls[0];
  expect(url).toBe("/api/v1/owner-remittances");
  expect(new Headers(input.headers).get(ownerRemittanceActorHeader)).toBe(actorId);
  expect(JSON.parse(String(input.body))).toMatchObject({ organizationId: owner.organizationId, ownerEntityId: owner.ownerEntityId,
    propertyId: owner.propertyId, statementSnapshotId: older.statementSnapshotId, amountMinor: 42475,
    evidenceDocumentId: "evidence", externalReference: "SYNTHETIC-CHECK" });
  expect(await screen.findByText("External remittance recorded")).toBeVisible();
  expect(screen.getByRole("link", { name: "View recorded remittance" })).toHaveAttribute("href",
    `/app/owner-statements/owner/remittances?propertyId=property&receipt=${remittanceId}`);
});

test("stops before loading statement series when the exact scoped context is absent", async () => {
  context.mockResolvedValueOnce({ mode: "ready" });
  await expect(open()).rejects.toThrow("Not found");
  expect(notFound).toHaveBeenCalledTimes(1);
  expect(listSeries).not.toHaveBeenCalled();
});

test("verifies the actor on a ready first-statement page and explains a failed verification", async () => {
  context.mockResolvedValue({ mode: "ready", owner: { ...owner, settlementOnly: false, latestStatement: null } });
  auth.mockRejectedValueOnce(new Error("Unable to verify the account"));
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  await open();
  expect(auth).toHaveBeenCalledOnce();
  expect(screen.getByText("Account verification unavailable")).toBeVisible();
  expect(screen.getByText("Refresh this page or sign in again to prepare a statement.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Recalculate" })).toBeDisabled();
  expect(request).not.toHaveBeenCalled();
});

test("retains the exact request after response loss, a zero payable refresh and a mismatched success", async () => {
  const paidOn = "2026-11-01";
  const receipt = { remittanceId, publicReference: "REM-FIXTURE", amountMinor: 42475, currencyCode: "USD", paidOn,
    statementSnapshotId: older.statementSnapshotId, journalTransactionId, availableOwnerPayableMinor: 0 };
  const request = vi.fn<(path: string, options: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ error: "Synthetic gateway error after commit" }, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ ...receipt, amountMinor: 42474 }, { status: 201 }))
    .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", request);
  const updatedOwner = { ...owner, ownerPayableMinor: 0 };
  const settled = { ...older, remittedMinor: older.netOwnerPositionMinor, availableToRemitMinor: 0 };
  const form = render(<OwnerRemittanceForm owner={owner} actorId={actorId} statement={older} disabled={false} />);
  fireEvent.change(screen.getByLabelText("Amount (USD)"), { target: { value: "424.75" } });
  fireEvent.change(screen.getByLabelText("Paid date"), { target: { value: paidOn } });
  fireEvent.change(screen.getByLabelText("External reference"), { target: { value: "SYNTHETIC-ORIGINAL" } });
  fireEvent.click(screen.getByRole("button", { name: "Record funds paid outside Crecy" }));
  expect(await screen.findByText("Remittance could not be confirmed")).toBeVisible();
  expect(screen.queryByText("Remittance not recorded")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Amount (USD)")).toBeDisabled();
  expect(refresh).not.toHaveBeenCalled();

  form.rerender(<OwnerRemittanceForm owner={updatedOwner} actorId={otherActorId} statement={settled} disabled={false} />);
  const retry = screen.getByRole("button", { name: "Retry the same remittance" });
  expect(retry).toBeDisabled();
  fireEvent.click(retry);
  expect(request).toHaveBeenCalledOnce();

  form.rerender(<OwnerRemittanceForm owner={updatedOwner} actorId={actorId} statement={settled} disabled={false} />);
  expect(within(screen.getByText("Available on selected statement").parentElement!).getByText("$0.00")).toBeVisible();
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  await waitFor(() => expect(retry).toBeEnabled());
  expect(screen.queryByText("External remittance recorded")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "View recorded remittance" })).not.toBeInTheDocument();
  fireEvent.click(retry);
  expect(await screen.findByText("External remittance recorded")).toBeVisible();
  expect(screen.getByRole("link", { name: "View recorded remittance" })).toHaveAttribute("href",
    `/app/owner-statements/owner/remittances?propertyId=property&receipt=${remittanceId}`);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
  expect(request.mock.calls[2]).toEqual(request.mock.calls[0]);
  expect(refresh).toHaveBeenCalledOnce();
});

const draftHash = "9".repeat(64);
const draftForOlderPeriod = {
  periodStart: older.periodStart, periodEnd: older.periodEnd, currencyCode: "USD", incomeMinor: 55000, expenseMinor: 0,
  managementFeeMinor: 0, netOwnerPositionMinor: 55000, sourceEntryCount: 1, sourceTransactionCount: 1,
  ledgerCutoffPostedAt: "2026-10-01T00:00:00Z", lines: [], sha256Hex: draftHash,
};
const correctedDraft = { ...draftForOlderPeriod, finalizedVersion: {
  statementSnapshotId: older.statementSnapshotId, versionNumber: older.versionNumber, matchesCalculation: false,
} };
const finalizationReceipt = { statementSnapshotId: "99000000-0000-4000-8000-000000000012",
  statementSeriesId: older.statementSeriesId, versionNumber: 3, currencyCode: "USD", sha256Hex: draftHash };

function calculateOlderPeriod() {
  fireEvent.change(screen.getByLabelText("Period start"), { target: { value: older.periodStart } });
  fireEvent.change(screen.getByLabelText("Period end"), { target: { value: older.periodEnd } });
  fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
}

test("uses the exact older period's finalized version when issuing a correction", async () => {
  context.mockResolvedValue({ mode: "ready", owner: { ...owner, settlementOnly: false } });
  const request = vi.fn<(path: string, options: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json(correctedDraft))
    .mockResolvedValueOnce(Response.json(finalizationReceipt, { status: 201 }));
  vi.stubGlobal("fetch", request);
  await open();
  expect(screen.getByText(`Latest finalized period: ${newest.periodStart} – ${newest.periodEnd}`)).toBeVisible();
  calculateOlderPeriod();
  expect(await screen.findByText("Correcting version 2 for this period")).toBeVisible();
  expect(screen.getByRole("link", { name: "Download finalized version 2 CSV" })).toHaveAttribute("href",
    `/api/v1/owner-statements/${older.statementSnapshotId}/export`);
  const submit = screen.getByRole("button", { name: "Finalize immutable snapshot" });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Correction reason"), { target: { value: "Include the later recorded expense" } });
  fireEvent.click(submit);
  expect(await screen.findByText(new RegExp(finalizationReceipt.statementSnapshotId))).toBeVisible();
  expect(request.mock.calls[1][0]).toBe("/api/v1/owner-statements/finalize");
  expect(new Headers(request.mock.calls[1][1].headers).get(paymentReviewActorHeader)).toBe(actorId);
  expect(JSON.parse(String(request.mock.calls[1][1].body))).toEqual({ organizationId: owner.organizationId,
    accountingBookId: owner.accountingBookId, ownerEntityId: owner.ownerEntityId, propertyId: owner.propertyId,
    periodStart: older.periodStart, periodEnd: older.periodEnd, expectedCalculationHash: draftHash,
    correctionReason: "Include the later recorded expense" });
});

test("keeps the correction editable after an initial scope denial and freezes the first unconfirmed submission", async () => {
  const scopeDenied = { code: "REVIEW_SCOPE_CHANGED", error: "Return to the original account and workspace to continue." };
  const request = vi.fn<(path: string, options: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json(correctedDraft))
    .mockResolvedValueOnce(Response.json(scopeDenied, { status: 409 }))
    .mockResolvedValueOnce(new Response("Synthetic lost acknowledgement", { status: 201 }))
    .mockResolvedValueOnce(Response.json(scopeDenied, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...finalizationReceipt, sha256Hex: "8".repeat(64) }, { status: 201 }))
    .mockResolvedValueOnce(Response.json(finalizationReceipt, { status: 201 }));
  vi.stubGlobal("fetch", request);
  const props = { owner: { ...owner, settlementOnly: false }, disabled: false, defaultPeriodStart: older.periodStart,
    defaultPeriodEnd: older.periodEnd };
  const view = render(<OwnerStatementPreparation {...props} actorId={actorId} />);
  fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
  await screen.findByText("Correcting version 2 for this period");
  const reason = screen.getByLabelText("Correction reason");
  fireEvent.change(reason, { target: { value: "Initial reviewed reason" } });
  const submit = screen.getByRole("button", { name: "Finalize immutable snapshot" });
  fireEvent.click(submit);
  expect(await screen.findByText(scopeDenied.error)).toBeVisible();
  expect(reason).toBeEnabled();
  expect(screen.getByLabelText("Period start")).toBeEnabled();

  fireEvent.change(reason, { target: { value: "Final reviewed correction reason" } });
  fireEvent.click(submit);
  expect(await screen.findByText("Finalization could not be confirmed")).toBeVisible();
  expect(reason).toBeDisabled();
  expect(screen.getByRole("button", { name: "Recalculate" })).toBeDisabled();
  expect(screen.getByLabelText("Period start")).toBeDisabled();

  const retry = screen.getByRole("button", { name: "Retry the same finalization" });
  view.rerender(<OwnerStatementPreparation {...props} actorId={otherActorId} />);
  expect(retry).toBeDisabled();
  fireEvent.click(retry);
  expect(request).toHaveBeenCalledTimes(3);
  view.rerender(<OwnerStatementPreparation {...props} actorId={actorId} />);
  fireEvent.click(retry);
  expect(await screen.findByText(scopeDenied.error)).toBeVisible();
  expect(screen.getByText("Finalization could not be confirmed")).toBeVisible();
  expect(reason).toBeDisabled();

  fireEvent.click(retry);
  await waitFor(() => expect(retry).toBeEnabled());
  expect(screen.queryByText("Statement finalized", { exact: true })).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(retry);
  expect(await screen.findByText(new RegExp(finalizationReceipt.statementSnapshotId))).toBeVisible();
  expect(refresh).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(6);
  const [, frozen] = request.mock.calls[2];
  const header = new Headers(frozen.headers);
  expect(header.get(paymentReviewActorHeader)).toBe(actorId);
  expect(header.get("idempotency-key")).toBe(new Headers(request.mock.calls[1][1].headers).get("idempotency-key"));
  expect(JSON.parse(String(frozen.body))).toMatchObject({ correctionReason: "Final reviewed correction reason",
    expectedCalculationHash: draftHash, propertyId: owner.propertyId, accountingBookId: owner.accountingBookId,
    organizationId: owner.organizationId, ownerEntityId: owner.ownerEntityId, periodStart: older.periodStart, periodEnd: older.periodEnd });
  for (const call of request.mock.calls.slice(3)) expect(call).toEqual(request.mock.calls[2]);
});

test("offers the original export for an exact already-finalized calculation without another write", async () => {
  context.mockResolvedValue({ mode: "ready", owner: { ...owner, settlementOnly: false } });
  const request = vi.fn().mockResolvedValueOnce(Response.json({ ...draftForOlderPeriod, finalizedVersion: {
    statementSnapshotId: older.statementSnapshotId, versionNumber: older.versionNumber, matchesCalculation: true,
  } }));
  vi.stubGlobal("fetch", request);
  await open();
  calculateOlderPeriod();
  expect(await screen.findByText("This calculation is already finalized")).toBeVisible();
  expect(screen.getByRole("link", { name: "Download finalized version 2 CSV" })).toHaveAttribute("href",
    `/api/v1/owner-statements/${older.statementSnapshotId}/export`);
  expect(screen.queryByRole("button", { name: "Finalize immutable snapshot" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Correction reason")).not.toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
});

test("withholds posting when the exact finalized version information is missing", async () => {
  context.mockResolvedValue({ mode: "ready", owner: { ...owner, settlementOnly: false } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(draftForOlderPeriod)));
  await open();
  calculateOlderPeriod();
  expect(await screen.findByText("The finalized version for this period could not be checked. Recalculate to try again.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Finalize immutable snapshot" })).not.toBeInTheDocument();
});


test("keeps the refused correction and links only to its scoped statement and remittances", async () => {
  context.mockResolvedValue({ mode: "ready", owner: { ...owner, settlementOnly: false } });
  const reason = "Include the vendor expense already on the ledger";
  const request = vi.fn().mockResolvedValueOnce(Response.json({ ...draftForOlderPeriod, finalizedVersion: {
    statementSnapshotId: older.statementSnapshotId, versionNumber: older.versionNumber, matchesCalculation: false,
  } })).mockResolvedValueOnce(Response.json({ code: ownerPayableBelowRemittedCode,
    error: "Recorded remittances leave too little owner payable for this correction." }, { status: 409 }));
  vi.stubGlobal("fetch", request);
  await open();
  calculateOlderPeriod();
  await screen.findByText("Correcting version 2 for this period");
  fireEvent.change(screen.getByLabelText("Correction reason"), { target: { value: reason } });
  fireEvent.click(screen.getByRole("button", { name: "Finalize immutable snapshot" }));
  const blocked = await screen.findByText("Correction blocked by recorded remittances");
  expect(within(blocked.closest('[role="alert"]')!).getByRole("link", { name: /^Review recorded remittances$/ }))
    .toHaveAttribute("href", `/app/owner-statements/${owner.ownerEntityId}/remittances?propertyId=${owner.propertyId}`);
  expect(screen.getByRole("link", { name: "Download finalized version 2 CSV" })).toHaveAttribute("href",
    `/api/v1/owner-statements/${older.statementSnapshotId}/export`);
  expect(screen.getByText(`SHA-256 ${draftHash}`)).toBeVisible();
  expect(screen.getByLabelText("Correction reason")).toHaveValue(reason);
  expect(screen.queryByText("Statement finalized", { exact: true })).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getByLabelText("Period end"), { target: { value: newest.periodEnd } });
  expect(screen.queryByRole("link", { name: /^Review recorded remittances$/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Download finalized version 2 CSV" })).not.toBeInTheDocument();
});

test("withholds correction links when the rejected calculation has no exact prior version", async () => {
  context.mockResolvedValue({ mode: "ready", owner: { ...owner, settlementOnly: false } });
  const request = vi.fn().mockResolvedValueOnce(Response.json({ ...draftForOlderPeriod, finalizedVersion: null }))
    .mockResolvedValueOnce(Response.json({ code: ownerPayableBelowRemittedCode,
      error: "Recorded remittances leave too little owner payable for this correction." }, { status: 409 }));
  vi.stubGlobal("fetch", request);
  await open();
  calculateOlderPeriod();
  fireEvent.click(await screen.findByRole("button", { name: "Finalize immutable snapshot" }));
  expect(await screen.findByText("Statement not ready", { exact: true })).toBeVisible();
  expect(screen.queryByRole("link", { name: /^Review recorded remittances$/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Download finalized version/ })).not.toBeInTheDocument();
});
