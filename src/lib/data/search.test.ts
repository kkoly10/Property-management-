import { beforeEach, expect, it, vi } from "vitest";
import { searchOperatorWorkspace } from "./search";
import { OPERATOR_SEARCH_LIMIT } from "@/lib/validation/search";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => ({ rpc: mocks.rpc }) }));

const organization = "a1000000-0000-4000-8000-000000000001";
const request = "a1000000-0000-4000-8000-000000000002";
const order = "a1000000-0000-4000-8000-000000000003";
const parent = `/app/maintenance/${request}`;
const exact = `${parent}/work-orders/${order}`;
const hit = { kind: "work_order", resourceId: order, title: "WO-TEST", status: "canceled", href: parent };

beforeEach(() => { vi.resetAllMocks(); });

it("retargets canceled and closed search hits to the exact work order using the existing RPC response", async () => {
  mocks.rpc.mockResolvedValue({ data: { items: [hit, { ...hit, status: "closed" }] }, error: null });
  const search = await searchOperatorWorkspace(organization, hit.title);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_operator_global_search", {
    p_organization_id: organization, p_query: hit.title, p_limit: OPERATOR_SEARCH_LIMIT,
  });
  expect(search).toMatchObject({ mode: "ready", query: hit.title, items: [
    { resourceId: order, href: exact, status: "canceled" }, { resourceId: order, href: exact, status: "closed" },
  ] });
});

it("preserves active, unrelated, noncanonical and already exact search destinations", async () => {
  const unchanged = [
    { ...hit, status: "assigned" },
    { ...hit, status: "completed" },
    { ...hit, kind: "maintenance_request", resourceId: request },
    { ...hit, kind: "document", href: `/app/documents?documentId=${order}` },
    { ...hit, href: `${parent}?view=history` },
    { ...hit, href: `${parent}#work-order` },
    { ...hit, href: "/app/maintenance/invalid-request" },
    { ...hit, resourceId: "invalid-order" },
    { ...hit, href: [parent] },
    { ...hit, resourceId: [order] },
    { ...hit, status: ["canceled"] },
    { ...hit, href: exact },
  ];
  mocks.rpc.mockResolvedValue({ data: { items: [...unchanged, { ...hit, href: `https://example.invalid${parent}` }] }, error: null });
  const search = await searchOperatorWorkspace(organization, hit.title);
  expect(search.items.map(({ href }) => href)).toEqual(unchanged.map(({ href }) => String(href)));
});
