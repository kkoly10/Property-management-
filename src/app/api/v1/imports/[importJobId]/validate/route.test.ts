import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: mocks.rpc,
    auth: { getUser: mocks.getUser },
    from: () => {
      const chain = { select: () => chain, eq: () => chain,
        maybeSingle: async () => ({ data: { import_type: "leases", sourceHeaders: ["Property", "Address", "Country", "Unit", "Rent", "Amount"] }, error: null }) };
      return chain;
    },
  }),
}));

import { POST } from "./route";

const jobId = "70000000-0000-4000-8000-000000000007";
const base = { propertyName: "Property", addressLine1: "Address", countryCode: "Country", unitCode: "Unit" };
const call = (mapping: Record<string, string>) => POST(new Request(`https://app.crecyos.com/api/v1/imports/${jobId}/validate`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ mapping, options: { dedupeMode: "strict", dateLocale: "en-US" } }),
}), { params: Promise.resolve({ importJobId: jobId }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "actor" } }, error: null });
  mocks.rpc.mockResolvedValue({ data: { status: "ready" }, error: null });
});

describe("POST /api/v1/imports/[importJobId]/validate money mapping", () => {
  it("validates when rent comes from a column converted at upload", async () => {
    expect((await call({ ...base, rentAmountMinor: "Rent" })).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it("refuses rent from an unconverted column before the command can read it as cents", async () => {
    const response = await call({ ...base, rentAmountMinor: "Amount" });
    expect(response.status).toBe(400);
    expect((await response.json() as { error: string }).error).toMatch(/Rent can only come from a column named/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
