import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TenancyCloseoutPage from "./page";

const mocks = vi.hoisted(() => ({
  context: vi.fn(), rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), is: vi.fn(), maybeSingle: vi.fn(), getUser: vi.fn(),
}));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc, from: mocks.from, auth: { getUser: mocks.getUser } }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => { throw new Error("Tenancy unavailable"); },
}));

const organizationId = "10000000-0000-4000-8000-000000000001";
const propertyId = "20000000-0000-4000-8000-000000000002";
const unitId = "30000000-0000-4000-8000-000000000003";
const tenancyId = "40000000-0000-4000-8000-000000000004";
const versionId = "50000000-0000-4000-8000-000000000005";
const documentId = "60000000-0000-4000-8000-000000000006";
const anotherUnit = "70000000-0000-4000-8000-000000000007";
const returned = {
  tenancyId, propertyId, propertyName: "Fixture Rental", householdName: "Former fixture household", unitCode: "2A",
  tenancyStatus: "closed", leaseStart: "2026-11-01", leaseEnd: "2026-12-31", possessionStart: "2026-11-01",
  localToday: "2026-12-20", canManage: false, state: "returned", version: 1, plannedReturnOn: null, returnedOn: "2026-12-17",
  accounting: null,
};
const leasePointer = { unit_id: unitId, leases: { signed_document_version_id: versionId } };
const openCloseout = () => TenancyCloseoutPage({ params: Promise.resolve({ tenancyId }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.rpc.mockImplementation(async (name) => ({ data: name === "get_tenancy_closeout" ? returned : null }));
  const query = { select: mocks.select, eq: mocks.eq, is: mocks.is, maybeSingle: mocks.maybeSingle };
  mocks.from.mockReturnValue(query);
  mocks.select.mockReturnValue(query);
  mocks.eq.mockReturnValue(query);
  mocks.is.mockReturnValue(query);
});
afterEach(cleanup);

it.each([unitId, null])("opens the same episode's recorded PDF for unit scope %s", async (documentUnit) => {
  mocks.maybeSingle.mockResolvedValueOnce({ data: leasePointer })
    .mockResolvedValueOnce({ data: { document_id: documentId, documents: { unit_id: documentUnit } } });
  render(await openCloseout());

  expect(screen.getByText("Former fixture household", { exact: false })).toBeVisible();
  expect(screen.getByText("2026-12-17", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Download recorded lease PDF" })).toHaveAttribute(
    "href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`,
  );
  expect(mocks.from.mock.calls).toEqual([["tenancies"], ["document_versions"]]);
  expect(mocks.eq.mock.calls).toEqual([
    ["organization_id", organizationId], ["id", tenancyId], ["property_id", propertyId],
    ["leases.organization_id", organizationId], ["leases.source", "operator_supplied"],
    ["organization_id", organizationId], ["id", versionId], ["upload_status", "clean"], ["mime_type", "application/pdf"],
    ["storage_bucket", "private-documents"], ["documents.organization_id", organizationId], ["documents.tenancy_id", tenancyId],
    ["documents.property_id", propertyId],
  ]);
  expect(mocks.is).toHaveBeenCalledExactlyOnceWith("leases.supersedes_lease_id", null);
});

it("does not look for a newer PDF when the lease has no exact recorded version", async () => {
  mocks.maybeSingle.mockResolvedValueOnce({ data: { ...leasePointer, leases: { signed_document_version_id: null } } });
  render(await openCloseout());

  expect(screen.queryByRole("link", { name: "Download recorded lease PDF" })).not.toBeInTheDocument();
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith("tenancies");
});

it.each([
  { data: null },
  { data: { document_id: documentId, documents: { unit_id: anotherUnit } } },
])("keeps the closeout visible without a locator when the file is unavailable in this scope", async (documentRead) => {
  mocks.maybeSingle.mockResolvedValueOnce({ data: leasePointer }).mockResolvedValueOnce(documentRead);
  render(await openCloseout());

  expect(screen.getByText("2026-12-17", { exact: true })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Download recorded lease PDF" })).not.toBeInTheDocument();
  expect(mocks.maybeSingle).toHaveBeenCalledTimes(2);
});

it("does not look up a lease when the exact closeout denies access", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002" } });

  await expect(openCloseout()).rejects.toThrow("Tenancy unavailable");
  expect(mocks.from).not.toHaveBeenCalled();
});

it("verifies the operator for a current handback and keeps historical readback separate", async () => {
  mocks.maybeSingle.mockResolvedValue({ data: null });
  mocks.getUser.mockResolvedValue({ data: { user: { id: documentId } }, error: null });
  mocks.rpc.mockImplementation(async (name) => ({ data: name === "get_tenancy_closeout"
    ? { ...returned, canManage: true, state: "open", tenancyStatus: "active", version: 0, returnedOn: null } : null }));
  render(await openCloseout());
  expect(mocks.getUser).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Actual handback date")).toBeEnabled();
  expect(screen.getByText("Possession and lease dates").closest("#returned-possession")).not.toBeNull();
});

it("verifies the operator for historical deposit management and leaves the register readable on auth failure", async () => {
  const deposit = { tenancyId, version: 0, localToday: "2026-12-20", currency: "USD", canManage: true, canUploadEvidence: false,
    obligationMinor: null, receivedMinor: "0", disposedMinor: "0", heldMinor: "0", entries: [], evidenceOptions: [] };
  mocks.rpc.mockImplementation(async (name) => ({ data: name === "get_tenancy_closeout" ? returned
    : name === "get_tenancy_deposit" ? deposit : null }));
  mocks.maybeSingle.mockResolvedValue({ data: null });
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: new Error("auth unavailable") })
    .mockResolvedValueOnce({ data: { user: { id: documentId } }, error: null });
  const { rerender } = render(await openCloseout());
  expect(mocks.getUser).toHaveBeenCalledOnce();
  expect(screen.getByRole("heading", { name: "Security deposit" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Save deposit record" })).toBeDisabled();
  rerender(await openCloseout());
  expect(screen.getByRole("button", { name: "Save deposit record" })).toBeEnabled();
});
