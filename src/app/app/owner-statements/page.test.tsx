import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OwnerStatementsPage from "./page";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), activeOrganization: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ url: "https://db.example.invalid" }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.activeOrganization }));
vi.mock("./invite-owner-button", () => ({ InviteOwnerButton: () => <button>Invite owner to portal</button> }));

const id = (n: number) => `fa000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [organizationId, ownerEntityId, propertyId, accountingBookId, statementSnapshotId, statementSeriesId] = [1,2,3,4,5,6].map(id);
const record = {
  organizationId, ownerEntityId, propertyId, accountingBookId, ownerName: "Retained owner", propertyName: "Fixture property",
  currencyCode: "USD", effectiveFrom: "2026-01-01", effectiveTo: null, ownerPayableMinor: 13750,
  settlementOnly: false, inviteHere: true, email: "preview@example.invalid", invitationState: "not_invited", invitationDelivery: null,
  latestStatement: { statementSeriesId, statementSnapshotId, periodStart: "2026-11-01", periodEnd: "2026-11-30",
    versionNumber: 2, netOwnerPositionMinor: 20000, remittedMinor: 6250, availableToRemitMinor: 13750, finalizedAt: "2026-12-01T00:00:00Z" },
};

beforeEach(() => { mocks.activeOrganization.mockResolvedValue(organizationId); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("shows independent totals, a pair cursor and exact statement destinations", async () => {
  const items = [record, ...Array.from({ length: 24 }, (_, i) => ({ ...record, propertyId: id(i + 10), inviteHere: false }))];
  const next = { propertyId: items.at(-1)!.propertyId, ownerEntityId };
  mocks.rpc.mockResolvedValueOnce({ data: { items, next, total: 56, invalidCursor: false }, error: null });
  render(await OwnerStatementsPage({ searchParams: Promise.resolve({}) }));

  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_owner_statement_preparation_page", {
    p_organization_id: organizationId, p_after_property_id: null, p_after_owner_entity_id: null, p_limit: 25,
  });
  expect(screen.getByText(/56 owner\/property relationships/)).toBeVisible();
  expect(screen.getAllByRole("article")).toHaveLength(25);
  expect(screen.getAllByRole("button", { name: "Invite owner to portal" })).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `/app/owner-statements?view=all&after=all.${next.propertyId}.${ownerEntityId}`);
  const card = within(screen.getAllByRole("article")[0]);
  expect(card.getByRole("link", { name: "CSV" })).toHaveAttribute("href", `/api/v1/owner-statements/${statementSnapshotId}/export`);
  expect(card.getByRole("link", { name: "Manage statement" })).toHaveAttribute("href", `/app/owner-statements/${ownerEntityId}?propertyId=${propertyId}`);
});

it("renders an exact retained payment card without exposing an invitation on a later page", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { items: [{ ...record, settlementOnly: true, inviteHere: false }], next: null,
    total: 2, invalidCursor: false }, error: null });
  render(await OwnerStatementsPage({ searchParams: Promise.resolve({ after: `all.${id(30)}.${ownerEntityId}` }) }));

  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_owner_statement_preparation_page", {
    p_organization_id: organizationId, p_after_property_id: id(30), p_after_owner_entity_id: ownerEntityId, p_limit: 25,
  });
  expect(screen.getByText(/Owner payable/)).toHaveTextContent("$137.50 · available on latest statement $137.50");
  expect(screen.getByRole("link", { name: "Review settlement" })).toHaveAttribute("href", `/app/owner-statements/${ownerEntityId}?propertyId=${propertyId}`);
  expect(screen.queryByRole("button", { name: "Invite owner to portal" })).not.toBeInTheDocument();
});

it("offers restart when the anchor has left the current scope", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { items: [], next: null, total: 2, invalidCursor: true }, error: null });
  render(await OwnerStatementsPage({ searchParams: Promise.resolve({ after: `all.${propertyId}.${ownerEntityId}` }) }));

  expect(screen.getByRole("alert")).toHaveTextContent("Statement preparation page unavailable");
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", "/app/owner-statements");
  expect(screen.queryByText(/No owner\/property relationships/)).not.toBeInTheDocument();
});
