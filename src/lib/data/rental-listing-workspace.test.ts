import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ workspace: vi.fn(), listings: vi.fn(), from: vi.fn(), rpc: vi.fn(),
  select: vi.fn(), eq: vi.fn(), neq: vi.fn() }));
vi.mock("@/lib/data/homeowner-rentals", () => ({ getRentalWorkspace: mocks.workspace }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { getRentalListingPublicationState, getRentalListingWorkspace } from "./rental-listings";

const unitId = "92000000-0000-4000-8000-000000000092";
const orgId = "91000000-0000-4000-8000-000000000091";
const bookId = "93000000-0000-4000-8000-000000000093";
const propertyId = "94000000-0000-4000-8000-000000000094";
const actorId = "98000000-0000-4000-8000-000000000098";
const listingId = "96000000-0000-4000-8000-000000000096";
const publicId = "99000000-0000-4000-8000-000000000099";
const workspace = {
  actorId,
  mode: "ready", organization: { organizationId: orgId, customerPath: "self_managing" },
  units: [{ id: unitId, unit_code: "Exact rental", property_id: propertyId }],
  properties: [{ id: propertyId, accounting_book_id: bookId }],
};
const publicationTarget = { actorId, organizationId: orgId, unitId, listingId };
const unrelatedBook = { id: "95000000-0000-4000-8000-000000000095", functional_currency_code: "USD" };

beforeEach(() => {
  vi.resetAllMocks();
  const listings = { select: mocks.select.mockReturnThis(), eq: mocks.eq.mockReturnThis(),
    neq: mocks.neq.mockReturnThis(), maybeSingle: mocks.listings };
  const emptyRows = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), data: [], error: null };
  mocks.from.mockImplementation((table: string) => table === "rental_listings" ? listings : emptyRows);
  mocks.listings.mockResolvedValue({ data: null, error: null });
  mocks.rpc.mockResolvedValue({ data: false, error: null });
});

it("uses the private rental property's exact book for a new listing", async () => {
  mocks.workspace.mockResolvedValue({ ...workspace, books: [unrelatedBook, { id: bookId, functional_currency_code: "CAD" }] });
  expect(await getRentalListingWorkspace(unitId)).toMatchObject({ mode: "ready", organizationId: orgId, actorId, unitId, currencyCode: "CAD", listing: null });
});

it("withholds a new editor if the exact rental book was not read, even with a different readable book", async () => {
  mocks.workspace.mockResolvedValue({ ...workspace, books: [unrelatedBook] });
  expect(await getRentalListingWorkspace(unitId)).toMatchObject({ mode: "error", unitId, listing: null });
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith("rental_listings");
});

it("still reads a saved listing using its recorded currency", async () => {
  mocks.workspace.mockResolvedValue({ ...workspace, books: [] });
  mocks.listings.mockResolvedValue({ data: { id: listingId, currency_code: "CAD" }, error: null });
  expect(await getRentalListingWorkspace(unitId)).toMatchObject({ mode: "ready", unitId, currencyCode: "CAD" });
});

it("looks up only current state for the exact listing, property, unit and actor without loading photos", async () => {
  mocks.workspace.mockResolvedValue(workspace);
  mocks.listings.mockResolvedValue({ data: {
    id: listingId, public_id: publicId, status: "paused", visibility: "unlisted", version: 4, available_on: "2026-12-31",
  }, error: null });
  expect(await getRentalListingPublicationState(publicationTarget)).toEqual({ mode: "ready", listing: {
    listingId, publicId, status: "paused", visibility: "unlisted", version: 4, availableOn: "2026-12-31",
  } });
  expect(mocks.workspace).toHaveBeenCalledExactlyOnceWith(unitId);
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith("rental_listings");
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith("id,public_id,status,visibility,version,available_on");
  expect(mocks.eq.mock.calls).toEqual([["organization_id", orgId], ["property_id", propertyId], ["unit_id", unitId], ["id", listingId]]);
  expect(mocks.neq).toHaveBeenCalledExactlyOnceWith("status", "closed");
});

it.each([
  { ...workspace, actorId: unitId },
  { ...workspace, organization: { ...workspace.organization, organizationId: unitId } },
  { ...workspace, organization: { ...workspace.organization, customerPath: "property_manager" }, canManageListing: false },
  { ...workspace, units: [] },
  { ...workspace, properties: [] },
])("withholds exact publication status outside live rental authority %#", async (currentWorkspace) => {
  mocks.workspace.mockResolvedValue(currentWorkspace);
  expect(await getRentalListingPublicationState(publicationTarget)).toEqual({ mode: "unavailable" });
  expect(mocks.from).not.toHaveBeenCalled();
});

it("does not substitute a separate listing for the old exact editor", async () => {
  mocks.workspace.mockResolvedValue(workspace);
  mocks.listings.mockResolvedValue({ data: { id: publicId }, error: null });
  expect(await getRentalListingPublicationState(publicationTarget)).toEqual({ mode: "unavailable" });
});

it("marks the retained listing as unavailable for sharing without rewriting its published receipt", async () => {
  mocks.workspace.mockResolvedValue({ ...workspace, books: [] });
  mocks.listings.mockResolvedValue({ data: {
    id: listingId, public_id: publicId, status: "published", visibility: "unlisted", version: 4, available_on: "2026-12-31",
    currency_code: "CAD",
  }, error: null });
  mocks.rpc.mockResolvedValue({ data: true, error: null });
  expect(await getRentalListingWorkspace(unitId)).toMatchObject({ mode: "ready", inventoryBlocked: true,
    listing: { id: listingId, status: "published" } });
  expect(await getRentalListingPublicationState(publicationTarget)).toMatchObject({ mode: "ready", listing: {
    listingId, publicId, status: "published", inventoryBlocked: true,
  } });
  expect(mocks.rpc.mock.calls).toEqual(Array.from({ length: 2 }, () => ["get_rental_inventory_blocker", {
    p_organization_id: orgId, p_unit_id: unitId,
  }]));
});
