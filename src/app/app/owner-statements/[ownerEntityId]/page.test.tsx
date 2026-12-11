import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperatorOwnerStatementContext, OwnerRemittanceStatement } from "@/lib/data/owner-statements";
import OwnerStatementPreparationPage from "./page";

const { context, listSeries, notFound } = vi.hoisted(() => ({ context: vi.fn(), listSeries: vi.fn(), notFound: vi.fn() }));
vi.mock("@/lib/data/owner-statements", () => ({
  getOperatorOwnerStatementContext: context, getOwnerRemittanceStatementSeries: listSeries,
}));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: async () => "organization" }));
vi.mock("next/navigation", () => ({ notFound, useRouter: () => ({ refresh: vi.fn() }) }));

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
  const remittanceId = "99000000-0000-4000-8000-000000000006";
  const request = vi.fn<(path: string, options: RequestInit) => Promise<Response>>(
    async () => Response.json({ remittanceId, publicReference: "REM-FIXTURE", amountMinor: 42475 }),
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
