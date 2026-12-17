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

  it("does not accept the wrong book currency while localizing field feedback", async () => {
    const form = setupForm();
    form.set("lang", "es-MX");
    form.set("currencyCode", "MXN");
    expect(await createEntityBookAction({ status: "idle" }, form)).toMatchObject({
      status: "error", message: "Revisa los campos marcados.",
      fieldErrors: { currencyCode: ["La moneda funcional debe corresponder al país de la entidad."] },
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("localizes a draft save without persisting presentation language, then carries Spanish to the portfolio choice", async () => {
    const form = setupForm();
    form.set("lang", "es-MX");
    form.set("saveDraft", "yes");
    rpc.mockResolvedValueOnce({ data: { revision: 2 }, error: null });
    expect(await createEntityBookAction({ status: "idle" }, form)).toMatchObject({
      status: "success", revision: 2, message: expect.stringContaining("Borrador guardado."),
    });
    expect(rpc).toHaveBeenNthCalledWith(1, "save_workspace_book_setup_draft", {
      p_organization_id: organizationId, p_expected_revision: 1,
      p_fields: { legalName: "Crecy Test Management", displayName: "Crecy Test", countryCode: "CA", entityType: "company", bookName: "Operating book" },
    });
    form.set("revision", "2");
    form.delete("saveDraft");
    rpc.mockResolvedValueOnce({ error: null });
    await createEntityBookAction({ status: "idle", revision: 2 }, form);
    expect(rpc).toHaveBeenNthCalledWith(2, "complete_workspace_book_setup", {
      p_organization_id: organizationId, p_expected_revision: 2,
      p_legal_name: "Crecy Test Management", p_display_name: "Crecy Test", p_country_code: "CA", p_entity_type: "company",
      p_currency_code: "CAD", p_book_name: "Operating book", p_operation_key: "30000000-0000-4000-8000-000000000003",
    });
    expect(redirect).toHaveBeenCalledExactlyOnceWith("/onboarding/property?lang=es-MX");
  });

  it("keeps the current portfolio path when no supported display language is selected", async () => {
    const form = setupForm();
    form.set("lang", "fr-CA");
    rpc.mockResolvedValueOnce({ error: null });
    await createEntityBookAction({ status: "idle" }, form);
    expect(redirect).toHaveBeenCalledExactlyOnceWith("/onboarding/property");
  });
});
