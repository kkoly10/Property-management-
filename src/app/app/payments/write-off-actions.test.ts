import { beforeEach, expect, it, vi } from "vitest";
import { readWriteOffChargePage } from "./write-off-actions";

const { activeOrganization, writeOffOptions } = vi.hoisted(() => ({ activeOrganization: vi.fn(), writeOffOptions: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("@/lib/data/finance", () => ({ getOperatorWriteOffOptions: writeOffOptions }));

const firstOrganization = "10000000-0000-4000-8000-000000000001";
const secondOrganization = "10000000-0000-4000-8000-000000000002";
const tenancy = "10000000-0000-4000-8000-000000000003";
const cursor = "10000000-0000-4000-8000-000000000004";

beforeEach(() => { activeOrganization.mockReset(); writeOffOptions.mockReset(); });

it("looks up the verified current workspace on every charge-page read and denies a stale tenancy after switching", async () => {
  activeOrganization.mockResolvedValueOnce(firstOrganization).mockResolvedValueOnce(secondOrganization);
  const firstPage = { charges: [{ chargeId: cursor }], nextId: cursor, total: 26 };
  writeOffOptions.mockResolvedValueOnce({ ...firstPage, mode: "ready", unavailable: false })
    .mockResolvedValueOnce({ mode: "ready", unavailable: true, charges: [] });
  await expect(readWriteOffChargePage(tenancy, null)).resolves.toEqual(firstPage);
  await expect(readWriteOffChargePage(tenancy, cursor)).resolves.toBeNull();
  expect(writeOffOptions.mock.calls).toEqual([[firstOrganization, tenancy, null], [secondOrganization, tenancy, cursor]]);
});

it("rejects malformed cursor or tenancy identifiers before reading finance data", async () => {
  await expect(readWriteOffChargePage(tenancy, "invalid cursor")).resolves.toBeNull();
  await expect(readWriteOffChargePage("invalid tenancy", cursor)).resolves.toBeNull();
  expect(writeOffOptions).not.toHaveBeenCalled();
});
