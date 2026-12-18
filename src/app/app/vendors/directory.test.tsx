import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OperatorVendorDetailPage from "./[vendorId]/page";
import OperatorVendorsPage from "./page";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), activeOrganization: vi.fn(), notFound: vi.fn(() => { throw new Error("Not found"); }) }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ url: "https://db.example.invalid" }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.activeOrganization }));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("./create-vendor-form", () => ({ CreateVendorForm: () => <button>Add vendor</button> }));
vi.mock("./[vendorId]/manage-vendor-form", () => ({ ManageVendorForm: ({ disabled }: { disabled: boolean }) => <button disabled={disabled}>Save vendor</button> }));

const organizationId = "a0000000-0000-4000-8000-000000000001";
const vendorId = "a0000000-0000-4000-8000-000000000002";
const vendor = {
  vendorId, displayName: "Original archived contractor", status: "archived", email: null, phoneE164: null,
  createdAt: "2026-12-01T00:00:00Z", workOrderCount: 2, openWorkOrderCount: 1, lastAssignedAt: null, canManage: false,
};
const summary = { all: 57, active: 18, inactive: 19, archived: 20 };

beforeEach(() => { mocks.activeOrganization.mockResolvedValue(organizationId); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("shows totals separately from the bounded page and preserves the exact detail link", async () => {
  const items = Array.from({ length: 25 }, (_, index) => ({ ...vendor,
    vendorId: `a0000000-0000-4000-8000-000000000${String(index + 100).padStart(3, "0")}`,
    displayName: `Contractor ${index + 1}`,
  }));
  const nextId = items[24].vendorId;
  mocks.rpc.mockResolvedValueOnce({ data: { summary, items, nextId, invalidCursor: false }, error: null });
  render(await OperatorVendorsPage({ searchParams: Promise.resolve({}) }));

  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_vendor_management_page", {
    p_organization_id: organizationId, p_view: "all", p_after_id: null, p_limit: 25,
  });
  expect(screen.getByText(/57 vendors on record/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Archived (20)" })).toHaveAttribute("href", "/app/vendors?view=archived");
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `/app/vendors?view=all&after=all.${nextId}`);
  expect(screen.getByRole("heading", { name: "Contractor 1" }).closest("a")).toHaveAttribute("href", `/app/vendors/${items[0].vendorId}`);
});

it("shows a coordinator limited to some properties the directory without the add form", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { summary: { all: 1, active: 1, inactive: 0, archived: 0 },
    items: [{ ...vendor, status: "active" }], nextId: null, invalidCursor: false, canManage: false }, error: null });
  render(await OperatorVendorsPage({ searchParams: Promise.resolve({}) }));

  expect(screen.getByRole("heading", { name: vendor.displayName })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add vendor" })).not.toBeInTheDocument();
  expect(screen.getByText(/You can assign any active vendor here/)).toBeVisible();
});

it("offers a first-page recovery when an archived anchor leaves the filter", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: { summary, items: [], nextId: null, invalidCursor: true }, error: null });
  render(await OperatorVendorsPage({ searchParams: Promise.resolve({ view: "archived", after: `archived.${vendorId}` }) }));

  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_vendor_management_page", {
    p_organization_id: organizationId, p_view: "archived", p_after_id: vendorId, p_limit: 25,
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Vendor page unavailable");
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", "/app/vendors?view=archived");
  expect(screen.queryByText(/No vendors/)).not.toBeInTheDocument();
});

it("opens an archived vendor with a distinct exact RPC and respects read-only access", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: vendor, error: null });
  render(await OperatorVendorDetailPage({ params: Promise.resolve({ vendorId }) }));

  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_vendor_management_detail", {
    p_organization_id: organizationId, p_vendor_id: vendorId,
  });
  expect(screen.getByRole("heading", { name: vendor.displayName })).toBeVisible();
  expect(screen.getByRole("button", { name: "Save vendor" })).toBeDisabled();
});

it("treats an unavailable vendor as not found without requesting the directory", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
  await expect(OperatorVendorDetailPage({ params: Promise.resolve({ vendorId }) })).rejects.toThrow("Not found");
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_vendor_management_detail", {
    p_organization_id: organizationId, p_vendor_id: vendorId,
  });
});
