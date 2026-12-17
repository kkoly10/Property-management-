import { beforeEach, expect, it, vi } from "vitest";

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({ url: "https://db.example.invalid" }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from, rpc }) }));

import { getImportJobDetail } from "./imports";

const organizationId = "10000000-0000-4000-8000-000000000001";
const sourceDocumentId = "10000000-0000-4000-8000-000000000002";
const importJobId = "10000000-0000-4000-8000-000000000003";
const versionId = "10000000-0000-4000-8000-000000000004";

function query(data: unknown) {
  return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data, error: null }) };
}

beforeEach(() => {
  vi.resetAllMocks();
  rpc.mockResolvedValue({ data: { id: importJobId, organizationId, sourceDocumentId, summary: {} }, error: null });
});

it("reads the original version through the already authorized job and checks the exact version's availability", async () => {
  const tables: Record<string, ReturnType<typeof query>> = {
    documents: query({ title: "Original portfolio" }), import_jobs: query({ source_document_version_id: versionId }), document_versions: query({ id: versionId }),
  };
  from.mockImplementation((table: string) => tables[table]);
  const result = await getImportJobDetail(organizationId, importJobId);
  expect(result.job).toMatchObject({ sourceDocumentId, sourceDocumentVersionId: versionId });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_import_job_detail", { p_organization_id: organizationId, p_import_job_id: importJobId });
  expect(tables.import_jobs.eq.mock.calls).toEqual([["id", importJobId], ["organization_id", organizationId], ["source_document_id", sourceDocumentId]]);
  expect(tables.document_versions.eq.mock.calls).toEqual([["id", versionId], ["organization_id", organizationId], ["document_id", sourceDocumentId], ["upload_status", "clean"]]);
});

it("keeps a readable job without substituting another source when its exact version is unavailable", async () => {
  const tables: Record<string, ReturnType<typeof query>> = {
    documents: query({ title: "Original portfolio" }), import_jobs: query({ source_document_version_id: versionId }), document_versions: query(null),
  };
  from.mockImplementation((table: string) => tables[table]);
  const result = await getImportJobDetail(organizationId, importJobId);
  expect(result).toMatchObject({ mode: "ready", job: { sourceDocumentId, sourceDocumentVersionId: null } });
  expect(tables.document_versions.maybeSingle).toHaveBeenCalledTimes(1);
});

it.each(["combined", "leases"])("returns the saved columns and options for a validated %s job", async (importType) => {
  const columns = { propertyName: "Building", addressLine1: "Street", countryCode: "Nation" };
  const options = { dedupeMode: "review", dateLocale: "en-CA" };
  const stored = importType === "combined"
    ? { mapping: columns, summary: { options } }
    : { mapping: { columns, options }, summary: {} };
  rpc.mockResolvedValue({
    data: { id: importJobId, organizationId, sourceDocumentId, importType, status: "ready", ...stored }, error: null,
  });
  const tables: Record<string, ReturnType<typeof query>> = {
    documents: query({ title: "Original portfolio" }), import_jobs: query({ source_document_version_id: versionId }), document_versions: query({ id: versionId }),
  };
  from.mockImplementation((table: string) => tables[table]);

  const result = await getImportJobDetail(organizationId, importJobId);
  expect(result.job?.mapping).toEqual({ columns, options });
});

it("does not query a source for a job the authoritative detail operation denied", async () => {
  rpc.mockResolvedValue({ data: null, error: { code: "42501" } });
  expect(await getImportJobDetail(organizationId, importJobId)).toEqual({ mode: "ready", job: null });
  expect(from).not.toHaveBeenCalled();
});
