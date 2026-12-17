import { beforeEach, expect, it, vi } from "vitest";
import { renewalExpectedActorHeader } from "@/lib/validation/tenancy-renewal";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const actorId = "30000000-0000-4000-8000-000000000003";
const versionId = "40000000-0000-4000-8000-000000000004";
const documentId = "50000000-0000-4000-8000-000000000005";
const page = { items: [], total: 0, selected: { id: versionId, documentId, label: "Reviewed renewal · version 2" },
  nextId: null, invalidCursor: false, scopeUnavailable: false };

function request(actor = actorId, organization = organizationId) {
  const query = new URLSearchParams({ organizationId: organization, query: "Current results", selectedId: versionId });
  return GET(new Request(`https://app.crecyos.com/api/v1/tenancies/${tenancyId}/renewal/documents?${query}`, {
    headers: { [renewalExpectedActorHeader]: actor },
  }), { params: Promise.resolve({ tenancyId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.rpc.mockResolvedValue({ data: page, error: null });
});

it("returns the exact selected version outside the search results for the verified renewal actor", async () => {
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual(page);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_tenancy_renewal_document_page", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_query: "Current results",
    p_after_id: null, p_selected_id: versionId, p_limit: 25,
  });
});

it("refuses a stale workspace or actor before reading any options", async () => {
  expect((await request(actorId, documentId)).status).toBe(409);
  expect(mocks.getUser).not.toHaveBeenCalled();
  expect((await request(documentId)).status).toBe(401);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("keeps an unavailable read retryable and an inaccessible tenancy private", async () => {
  mocks.rpc.mockRejectedValueOnce(new Error("Disconnected")).mockResolvedValueOnce({ data: null, error: { code: "P0002" } });
  expect((await request()).status).toBe(503);
  expect((await request()).status).toBe(404);
});
