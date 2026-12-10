import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OperatorOwnerStatementContext, OwnerRemittance } from "@/lib/data/owner-statements";
import OwnerRemittanceHistoryPage from "./page";

const { workspace, activeOrganization } = vi.hoisted(() => ({ workspace: vi.fn(), activeOrganization: vi.fn() }));
vi.mock("@/lib/data/owner-statements", () => ({ getOperatorOwnerStatementWorkspace: workspace }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));

const id = (number: number) => `99000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const organizationId = id(31);
const ownerEntityId = id(32);
const propertyId = id(33);
const accountingBookId = id(34);
const statementSnapshotId = id(35);
const otherPropertyId = id(36);
const otherOwnerId = id(37);
const otherOrganizationId = id(38);
const path = `/app/owner-statements/${ownerEntityId}/remittances?propertyId=${propertyId}`;

const receipts: OwnerRemittance[] = Array.from({ length: 26 }, (_, offset) => ({
  remittanceId: id(offset + 1), publicReference: `REM-${String(offset + 1).padStart(3, "0")}`, amountMinor: 12525, currencyCode: "USD",
  statementSnapshotId: offset === 1 ? null : statementSnapshotId, paidOn: "2026-10-06", recordedAt: "2026-10-07T11:22:00Z",
  externalReference: offset === 0 ? "First external check" : null, evidenceDocumentId: id(39),
}));
const owner: OperatorOwnerStatementContext = {
  organizationId, ownerEntityId, propertyId, accountingBookId, ownerName: "Synthetic owner", propertyName: "Synthetic property",
  currencyCode: "USD", ownerPayableMinor: 30000, effectiveFrom: "2026-09-01", effectiveTo: null, email: null,
  invitationState: "active", invitationDelivery: null, settlementOnly: true, settlementVerificationRequired: true,
  evidenceDocuments: [], remittances: receipts, latestStatement: null,
};
const otherReceipt = { ...receipts[0], remittanceId: id(40), publicReference: "REM-FOREIGN" };

function request(query: { propertyId?: string; after?: string; receipt?: string } = {}, actorOwnerId = ownerEntityId) {
  return OwnerRemittanceHistoryPage({ params: Promise.resolve({ ownerEntityId: actorOwnerId }),
    searchParams: Promise.resolve({ propertyId, ...query }) });
}

beforeEach(() => {
  activeOrganization.mockReset().mockResolvedValue(organizationId);
  workspace.mockReset().mockResolvedValue({ mode: "ready", owners: [owner,
    { ...owner, propertyId: otherPropertyId, remittances: [otherReceipt] },
    { ...owner, ownerEntityId: otherOwnerId, remittances: [otherReceipt] },
  ] });
});
afterEach(cleanup);

test("reaches later receipts across stable pages in the exact settlement workspace", async () => {
  const first = render(await request());
  expect(workspace).toHaveBeenCalledWith(organizationId);
  expect(screen.getByText("26 recorded remittances")).toBeVisible();
  const firstPage = within(screen.getByRole("list", { name: "External remittances" }));
  expect(firstPage.getAllByRole("listitem")).toHaveLength(20);
  expect(firstPage.getAllByRole("link")[0]).toHaveTextContent("REM-026");
  expect(firstPage.getAllByRole("link").at(-1)).toHaveTextContent("REM-007");
  expect(firstPage.queryByText("REM-FOREIGN")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}&after=remittances.${id(7)}`);
  first.unmount();

  render(await request({ after: `remittances.${id(7)}` }));
  const secondPage = within(screen.getByRole("list", { name: "External remittances" }));
  expect(secondPage.getAllByRole("listitem")).toHaveLength(6);
  expect(secondPage.getAllByRole("link")[0]).toHaveTextContent("REM-006");
  expect(secondPage.getByRole("link", { name: "REM-001" })).toHaveAttribute("href", `${path}&receipt=${id(1)}&after=remittances.${id(7)}`);
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("link", { name: "Next page" })).not.toBeInTheDocument();
});

test("opens the exact historical receipt and its original statement without settlement controls", async () => {
  render(await request({ after: `remittances.${id(7)}`, receipt: id(1) }));
  expect(screen.getByRole("heading", { name: "REM-001" })).toBeVisible();
  expect(screen.getByText("First external check")).toBeVisible();
  expect(screen.getByText("Recorded as paid outside Crecy")).toBeVisible();
  expect(screen.getByText("$125.25")).toBeVisible();
  expect(screen.getByRole("link", { name: "Download linked statement CSV" })).toHaveAttribute("href", `/api/v1/owner-statements/${statementSnapshotId}/export`);
  expect(screen.getByRole("link", { name: "Remittance history" })).toHaveAttribute("href", `${path}&after=remittances.${id(7)}`);
  expect(screen.queryByRole("button", { name: /record|pay/i })).not.toBeInTheDocument();
});

test("keeps a legacy remittance reachable without creating a statement link", async () => {
  render(await request({ receipt: id(2) }));
  expect(screen.getByRole("heading", { name: "REM-002" })).toBeVisible();
  expect(screen.getByText("This receipt has no linked statement.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Download linked statement CSV" })).not.toBeInTheDocument();
});

test("denies known receipts from neighboring tuples and a row outside the active workspace", async () => {
  await expect(request({ receipt: otherReceipt.remittanceId })).rejects.toThrow("NOT_FOUND");
  await expect(request({ propertyId: otherPropertyId, receipt: id(1) })).rejects.toThrow("NOT_FOUND");
  await expect(request({ receipt: id(1) }, otherOwnerId)).rejects.toThrow("NOT_FOUND");
  activeOrganization.mockResolvedValue(otherOrganizationId);
  await expect(request({ receipt: id(1) })).rejects.toThrow("NOT_FOUND");
});

test("refuses a foreign cursor and offers a reset without exposing records", async () => {
  render(await request({ after: `remittances.${otherReceipt.remittanceId}` }));
  expect(screen.getByText("Remittance page unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("list", { name: "External remittances" })).not.toBeInTheDocument();
});
