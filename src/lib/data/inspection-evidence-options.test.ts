import { beforeEach, expect, it, vi } from "vitest";
import { getInspectionEvidenceOptionsPage } from "./inspection-evidence-options";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "10000000-0000-4000-8000-000000000002";
const inspectionId = "10000000-0000-4000-8000-000000000003";
const selectedId = "10000000-0000-4000-8000-000000000004";
const afterId = "10000000-0000-4000-8000-000000000005";
const item = { versionId: selectedId, title: "Unit inspection", version: 1, filename: "older-scan.pdf" };
const empty = { canAttach: true, items: [], total: 0, nextId: null, selected: null, invalidCursor: false };

function read(input: { query?: string; selectedId?: string; afterId?: string } = {}) {
  return getInspectionEvidenceOptionsPage(organizationId, tenancyId, inspectionId, input);
}

beforeEach(() => rpc.mockReset());

it("uses a bounded read in the exact scope and preserves a selected version outside the search", async () => {
  rpc.mockResolvedValue({ data: { ...empty, selected: { ...item, objectKey: "private/path" }, invalidCursor: true }, error: null });
  expect(await read({ query: "  newer scan  ", selectedId, afterId })).toEqual({
    ...empty, mode: "ready", scopeUnavailable: false, selected: item, invalidCursor: true,
  });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_condition_inspection_evidence_page", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId,
    p_query: "newer scan", p_selected_version_id: selectedId, p_after_version_id: afterId, p_limit: 25,
  });
});

it("hides attachment choices for a readable scope without attachment authority", async () => {
  rpc.mockResolvedValueOnce({ data: { ...empty, canAttach: false }, error: null });
  expect(await read()).toEqual({ ...empty, mode: "ready", canAttach: false, scopeUnavailable: true });
});

it.each(["P0002", "42501", "28000"])("returns no metadata for inaccessible scope %s", async (code) => {
  rpc.mockResolvedValueOnce({ data: { ...empty, selected: item }, error: { code } });
  expect(await read({ selectedId })).toEqual({ mode: "missing" });
});

it("fails closed on mismatched selections, leaked rows, and invalid continuations", async () => {
  rpc.mockResolvedValueOnce({ data: { ...empty, selected: item }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, items: [item], total: 1, canAttach: false }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, items: [item], total: 2, nextId: afterId }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, items: [item], total: 1, invalidCursor: true }, error: null });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    expect(await read({ selectedId: afterId, afterId })).toEqual({ mode: "error", requestId: expect.any(String) });
  }
});
