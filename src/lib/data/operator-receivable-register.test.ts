import { beforeEach, expect, it, vi } from "vitest";
import { getOperatorReceivableRegister } from "./finance";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const id = (number: number) => `90000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const organization = id(1);
const property = id(2);
const cursor = id(3);
const item = { tenancyId: id(4), propertyName: "Fixture court", unitCode: "101", tenancyStatus: "closed",
  currencyCode: "USD", balanceMinor: -5000, nextDueDate: null, nextDueStatus: null, nextDueAmountMinor: null };
const totals = [{ currencyCode: "USD", outstandingMinor: 23000, creditMinor: 5000 }];
const page = { items: [item], nextId: item.tenancyId, total: 30, unavailable: false, totals };

beforeEach(() => rpc.mockReset().mockResolvedValue({ data: page, error: null }));

it("calls the bounded organization and property reader with the cursor ID and preserves whole-scope totals", async () => {
  await expect(getOperatorReceivableRegister(organization, {
    balanceProperty: property, balanceAfter: `balances.${property}.${cursor}`,
  })).resolves.toEqual({ ...page, mode: "ready" });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_receivable_page", {
    p_organization_id: organization, p_property_id: property, p_after_id: cursor, p_tenancy_id: null, p_limit: 25,
  });
});

it("never renders rows for a cursor from a different property filter", async () => {
  await expect(getOperatorReceivableRegister(organization, {
    balanceProperty: id(8), balanceAfter: `balances.${property}.${cursor}`,
  })).resolves.toEqual({ mode: "ready", items: [], total: 0, nextId: null, unavailable: true, totals });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_receivable_page", {
    p_organization_id: organization, p_property_id: null, p_after_id: null, p_tenancy_id: null, p_limit: 1,
  });
});

it("opens the exact selected tenancy without a page lookup and suppresses invalid selections", async () => {
  rpc.mockResolvedValueOnce({ data: { ...page, nextId: null, total: 1 }, error: null });
  await expect(getOperatorReceivableRegister(organization, { balanceTenancy: item.tenancyId }))
    .resolves.toMatchObject({ mode: "ready", total: 1, items: [item] });
  expect(rpc).toHaveBeenLastCalledWith("get_operator_receivable_page", {
    p_organization_id: organization, p_property_id: null, p_after_id: null, p_tenancy_id: item.tenancyId, p_limit: 25,
  });
  rpc.mockResolvedValueOnce({ data: { ...page, unavailable: true }, error: null });
  await expect(getOperatorReceivableRegister(organization, { balanceTenancy: id(100) }))
    .resolves.toMatchObject({ mode: "ready", unavailable: true, items: [], nextId: null, totals });
});

it("keeps balances unavailable until schema expansion rather than reading the whole legacy register", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
  await expect(getOperatorReceivableRegister(organization, {})).resolves.toMatchObject({ mode: "error", totals: [] });
  expect(rpc).toHaveBeenCalledTimes(1);
});
