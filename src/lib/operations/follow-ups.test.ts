import { beforeEach, expect, it, vi } from "vitest";
import { getOperationalAttentionPage } from "./follow-ups";

const { createClient, rpc } = vi.hoisted(() => ({ createClient: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const cursor = { kind: "inquiry", resourceId: "20000000-0000-4000-8000-000000000002", dueOn: null } as const;

beforeEach(() => {
  rpc.mockReset();
  createClient.mockReset().mockResolvedValue({ rpc });
});

it("keeps an undated valid anchor and the independent total", async () => {
  rpc.mockResolvedValue({ data: { count: 37, hasMore: false, items: [] }, error: null });
  await expect(getOperationalAttentionPage(organizationId, cursor)).resolves.toEqual({ mode: "ready", count: 37, hasMore: false, items: [] });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operational_attention_page", {
    p_organization_id: organizationId, p_after_kind: "inquiry", p_after_resource_id: cursor.resourceId, p_after_due_on: null,
  });
});

it("uses the selected filter and independently validates a filtered continuation", async () => {
  rpc.mockResolvedValueOnce({ data: { count: 41, hasMore: true, items: [] }, error: null })
    .mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_ATTENTION_CURSOR" } });
  await expect(getOperationalAttentionPage(organizationId, null, "overdue")).resolves.toEqual({
    mode: "ready", count: 41, hasMore: true, items: [],
  });
  expect(rpc).toHaveBeenNthCalledWith(1, "get_filtered_operational_attention_page", {
    p_organization_id: organizationId, p_filter: "overdue", p_after_kind: null,
    p_after_resource_id: null, p_after_due_on: null, p_after_filter: null,
  });
  await expect(getOperationalAttentionPage(organizationId, cursor, "waiting")).resolves.toEqual({ mode: "invalid_cursor" });
  expect(rpc).toHaveBeenNthCalledWith(2, "get_filtered_operational_attention_page", {
    p_organization_id: organizationId, p_filter: "waiting", p_after_kind: "inquiry",
    p_after_resource_id: cursor.resourceId, p_after_due_on: null, p_after_filter: "waiting",
  });
});

it("marks the exact database cursor refusal as invalid without treating a scope or transport error as pagination", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "22023", message: "INVALID_ATTENTION_CURSOR" } })
    .mockResolvedValueOnce({ error: { code: "42501", message: "ORGANIZATION_SCOPE_DENIED" } })
    .mockRejectedValueOnce(new Error("Request interrupted"));
  await expect(getOperationalAttentionPage(organizationId, cursor)).resolves.toEqual({ mode: "invalid_cursor" });
  await expect(getOperationalAttentionPage(organizationId, cursor)).resolves.toEqual({ mode: "unavailable" });
  await expect(getOperationalAttentionPage(organizationId, cursor)).resolves.toEqual({ mode: "unavailable" });
});
