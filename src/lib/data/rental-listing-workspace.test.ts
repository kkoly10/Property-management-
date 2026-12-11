import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ workspace: vi.fn(), listings: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/data/homeowner-rentals", () => ({ getRentalWorkspace: mocks.workspace }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: mocks.from }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { getRentalListingWorkspace } from "./rental-listings";

const unitId = "92000000-0000-4000-8000-000000000092";
const orgId = "91000000-0000-4000-8000-000000000091";
const bookId = "93000000-0000-4000-8000-000000000093";
const propertyId = "94000000-0000-4000-8000-000000000094";
const workspace = {
  mode: "ready", organization: { organizationId: orgId, customerPath: "self_managing" },
  units: [{ id: unitId, unit_code: "Exact rental", property_id: propertyId }],
  properties: [{ id: propertyId, accounting_book_id: bookId }],
};
const unrelatedBook = { id: "95000000-0000-4000-8000-000000000095", functional_currency_code: "USD" };

beforeEach(() => {
  vi.resetAllMocks();
  const listings = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(), maybeSingle: mocks.listings };
  const emptyRows = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), data: [], error: null };
  mocks.from.mockImplementation((table: string) => table === "rental_listings" ? listings : emptyRows);
  mocks.listings.mockResolvedValue({ data: null, error: null });
});

it("uses the private rental property's exact book for a new listing", async () => {
  mocks.workspace.mockResolvedValue({ ...workspace, books: [unrelatedBook, { id: bookId, functional_currency_code: "CAD" }] });
  expect(await getRentalListingWorkspace(unitId)).toMatchObject({ mode: "ready", organizationId: orgId, unitId, currencyCode: "CAD", listing: null });
});

it("withholds a new editor if the exact rental book was not read, even with a different readable book", async () => {
  mocks.workspace.mockResolvedValue({ ...workspace, books: [unrelatedBook] });
  expect(await getRentalListingWorkspace(unitId)).toMatchObject({ mode: "error", unitId, listing: null });
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith("rental_listings");
});

it("still reads a saved listing using its recorded currency", async () => {
  mocks.workspace.mockResolvedValue({ ...workspace, books: [] });
  mocks.listings.mockResolvedValue({ data: { id: "96000000-0000-4000-8000-000000000096", currency_code: "CAD" }, error: null });
  expect(await getRentalListingWorkspace(unitId)).toMatchObject({ mode: "ready", unitId, currencyCode: "CAD" });
});
