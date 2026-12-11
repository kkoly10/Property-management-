import { beforeEach, expect, it, vi } from "vitest";
import { getOrganizationSetupDraft } from "./setup";

const { config, createClient, rpc } = vi.hoisted(() => ({ config: vi.fn(), createClient: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: vi.fn() }));

const intentId = "30000000-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue({});
  createClient.mockResolvedValue({ rpc });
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
