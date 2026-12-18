import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), download: vi.fn(), csv: "" }));

function query(result: unknown) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "order", "limit"]) chain[method] = () => chain;
  chain.maybeSingle = async () => result;
  return chain;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: mocks.rpc,
    auth: { getUser: mocks.getUser },
    from: (table: string) => table === "documents"
      ? query({ data: { id: documentId, organization_id: organizationId, property_id: null }, error: null })
      : query({ data: { id: versionId, storage_bucket: "documents", storage_path: "p", mime_type: "text/csv", upload_status: "clean" }, error: null }),
    storage: { from: () => ({ download: mocks.download }) },
  }),
}));

import { POST } from "./route";

const organizationId = "20000000-0000-4000-8000-000000000002";
const documentId = "60000000-0000-4000-8000-000000000006";
const versionId = "50000000-0000-4000-8000-000000000005";

function request(importType: string) {
  return new Request("https://app.crecyos.com/api/v1/imports", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "import-key-0001" },
    body: JSON.stringify({ organizationId, sourceDocumentId: documentId, importType }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "actor" } }, error: null });
  mocks.download.mockImplementation(async () => ({ data: new Blob([mocks.csv]), error: null }));
  mocks.rpc.mockResolvedValue({ data: { importJobId: "70000000-0000-4000-8000-000000000007" }, error: null });
});

describe("POST /api/v1/imports amount conversion", () => {
  it("stores dollar rent and balances as minor units before the job is created", async () => {
    mocks.csv = "Unit,Rent,Opening Balance,Bedrooms\n101,\"$1,850.00\",(25.50),2\n102,185000,,1\n";
    const response = await POST(request("combined"));
    expect(response.status).toBe(201);
    const args = mocks.rpc.mock.calls[0][1] as { p_source_rows: Array<Record<string, string>>; p_source_headers: string[] };
    expect(args.p_source_headers).toEqual(["Unit", "Rent", "Opening Balance", "Bedrooms"]);
    expect(args.p_source_rows).toEqual([
      { Unit: "101", Rent: "185000", "Opening Balance": "-2550", Bedrooms: "2" },
      { Unit: "102", Rent: "18500000", "Opening Balance": "", Bedrooms: "1" },
    ]);
  });

  it("refuses an ambiguous amount with its row and column and creates nothing", async () => {
    mocks.csv = "Unit,Rent\n101,1850\n102,\"1.850,00\"\n";
    const response = await POST(request("leases"));
    expect(response.status).toBe(422);
    const body = await response.json() as { error: string; code: string };
    expect(body.code).toBe("IMPORT_AMOUNT_UNCLEAR");
    expect(body.error).toContain("data row 2, “Rent”: “1.850,00” is not a clear amount");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("leaves legs without money untouched", async () => {
    mocks.csv = "Property Name,Unit,Rent\nMaple,101,not money\n";
    expect((await POST(request("portfolio"))).status).toBe(201);
    expect((mocks.rpc.mock.calls[0][1] as { p_source_rows: unknown }).p_source_rows).toEqual([{ "Property Name": "Maple", Unit: "101", Rent: "not money" }]);
  });
});
