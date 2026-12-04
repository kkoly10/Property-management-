import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const getActiveOrganizationId = vi.fn();
const redirect = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId }));
vi.mock("next/navigation", () => ({ redirect }));

const { createEntityBookAction } = await import("./actions");
const organizationId = "30000000-0000-4000-8000-000000000001";
const differentId = "30000000-0000-4000-8000-000000000002";

function setupForm() {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    organizationId,
    revision: "1",
    legalName: "Crecy Test Management",
    displayName: "Crecy Test",
    countryCode: "CA",
    entityType: "company",
    currencyCode: "CAD",
    bookName: "Operating book",
    idempotencyKey: "30000000-0000-4000-8000-000000000003",
  })) form.set(key, value);
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  getActiveOrganizationId.mockResolvedValue(organizationId);
});

describe("workspace book setup", () => {
  it("rejects the old tab after the selected workspace changes", async () => {
    getActiveOrganizationId.mockResolvedValue(differentId);
    const result = await createEntityBookAction({ status: "idle" }, setupForm());
    expect(result).toMatchObject({ status: "error", message: expect.stringContaining("selected workspace changed") });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sends the rendered revision and requires a fresh view if another device saved first", async () => {
    rpc.mockResolvedValue({ error: { message: "WORKSPACE_SETUP_REVISION_CHANGED" } });
    const result = await createEntityBookAction({ status: "idle" }, setupForm());
    expect(result).toMatchObject({ status: "error", message: expect.stringContaining("draft changed") });
    expect(rpc).toHaveBeenCalledWith("complete_workspace_book_setup", expect.objectContaining({
      p_organization_id: organizationId,
      p_expected_revision: 1,
      p_currency_code: "CAD",
    }));
    expect(redirect).not.toHaveBeenCalled();
  });
});
