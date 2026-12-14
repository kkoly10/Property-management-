import { beforeEach, expect, it, vi } from "vitest";
import { getOrganizationSetupDraft, getWorkspaceSetup } from "./setup";

const { config, createClient, from, rpc } = vi.hoisted(() => ({
  config: vi.fn(), createClient: vi.fn(), from: vi.fn(), rpc: vi.fn(),
}));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: vi.fn() }));

const intentId = "30000000-0000-4000-8000-000000000001";
const organizationId = "30000000-0000-4000-8000-000000000002";

function setupQuery(data: unknown = [], error: unknown = null) {
  return {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data, error }),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue({});
  createClient.mockResolvedValue({ from, rpc });
});

it("keeps a successful scoped progress read when the optional pricing preference is unavailable", async () => {
  const books = setupQuery([{ id: "open-book" }]);
  const properties = setupQuery();
  from.mockReturnValueOnce(books).mockReturnValueOnce(properties);
  rpc.mockRejectedValueOnce(new Error("Fixture pricing read interrupted"));

  await expect(getWorkspaceSetup(organizationId, false)).resolves.toEqual({
    mode: "ready", hasBook: true, hasInventory: false, pricing: null,
  });
  expect(from.mock.calls).toEqual([["accounting_books"], ["properties"]]);
  expect(books.eq.mock.calls).toEqual([["organization_id", organizationId], ["status", "open"]]);
  expect(properties.eq).toHaveBeenCalledExactlyOnceWith("organization_id", organizationId);
  expect(properties.is).toHaveBeenCalledExactlyOnceWith("archived_at", null);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_workspace_setup_pricing", { p_organization_id: organizationId });
});

it.each(["books", "inventory"])("reports setup progress unavailable when the %s read fails", async (failedRead) => {
  const failure = setupQuery(null, { code: "fixture-unavailable" });
  from.mockReturnValueOnce(failedRead === "books" ? failure : setupQuery())
    .mockReturnValueOnce(failedRead === "inventory" ? failure : setupQuery());
  rpc.mockResolvedValue({ data: { plan: "pro", country: "CA", period: "annual" }, error: null });

  await expect(getWorkspaceSetup(organizationId, false)).resolves.toEqual({ mode: "unavailable" });
});

it("returns an unavailable progress state after an interrupted connection", async () => {
  createClient.mockRejectedValueOnce(new Error("Fixture connection interrupted"));
  await expect(getWorkspaceSetup(organizationId, false)).resolves.toEqual({ mode: "unavailable" });
});

it("distinguishes disconnected setup from a configured draft read", async () => {
  config.mockReturnValue(null);
  await expect(getOrganizationSetupDraft("self_managing")).resolves.toEqual({ mode: "setup" });
  expect(createClient).not.toHaveBeenCalled();
});

it("returns the server's explicit revision zero as a usable empty draft", async () => {
  const draft = { revision: 0, fields: {}, operationKey: null };
  rpc.mockResolvedValue({ data: draft, error: null });
  await expect(getOrganizationSetupDraft("self_managing", intentId)).resolves.toEqual({ mode: "ready", draft });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_organization_setup_draft", { p_start_path: "self_managing", p_signup_intent: intentId });
});

it.each([
  { data: null, error: { code: "fixture-unavailable" } },
  { data: { fields: {}, operationKey: null }, error: null },
])("reports unavailable when the configured reader cannot return a valid draft", async (response) => {
  rpc.mockResolvedValue(response);
  await expect(getOrganizationSetupDraft("property_manager")).resolves.toEqual({ mode: "unavailable" });
});

it("reports unavailable after an interrupted draft read", async () => {
  rpc.mockRejectedValue(new Error("Fixture connection interrupted"));
  await expect(getOrganizationSetupDraft("property_manager")).resolves.toEqual({ mode: "unavailable" });
});
