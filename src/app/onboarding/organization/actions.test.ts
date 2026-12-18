import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { organizationConsentReview } from "./consent-review";

/**
 * The consent gate in the organization-creation action.
 *
 * The protection under test is the one that survives a release: the page renders a binding, the
 * operator ticks the box, and then the artifacts change underneath them. Publishing Terms 1.0.1 is
 * exactly that event — a browser left open on the 1.0.0 screen still holds the old binding, and
 * accepting it would record that this operator agreed to text they were never shown.
 *
 * These drive the real action against the real registry; only the Supabase and navigation edges are
 * stubbed, and the stale case never reaches them.
 */
const rpc = vi.fn();
const getUser = vi.fn();
const getSignupPricingIntent = vi.fn();
const setActiveOrganization = vi.fn();
const redirect = vi.fn((path: string) => { throw new Error(`REDIRECT:${path}`); });

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));
const createAdminClient = vi.fn(() => ({ rpc }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient }));
vi.mock("@/lib/organization/actions", () => ({ setActiveOrganization }));
vi.mock("@/lib/organization/setup", () => ({ getSignupPricingIntent }));
vi.mock("next/navigation", () => ({ redirect }));

const { createOrganizationAction, resumeClaimedOrganizationAction } = await import("./actions");
const { buildConsentBinding, listArchivedLegalDocuments, resolveOrganizationConsent } = await import("@/lib/legal/registry");

const formWith = (consentVersion: string) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    displayName: "Maple Court Management",
    slug: "maple-court",
    customerPath: "property_manager",
    headquartersCountryCode: "US",
    defaultLocale: "en-US",
    defaultTimeZone: "America/New_York",
    acceptedTerms: "on",
    consentVersion,
    idempotencyKey: "3f1c0b3e-6a5d-4d64-9f1e-2a8b7c6d5e40",
  })) form.set(key, value);
  return form;
};

const currentBinding = () => {
  const resolution = resolveOrganizationConsent({ requirePublished: true });
  if (!resolution.ok) throw new Error(`the published documents did not resolve: ${resolution.reason}`);
  return resolution.binding.version;
};

const saved = { ...process.env };
beforeEach(() => {
  // Production, so the action must bind to PUBLISHED artifacts. Testing the gate in a relaxed
  // environment would prove nothing about the environment that matters.
  process.env.CRECY_DEPLOYMENT_ENV = "production";
  delete process.env.VERCEL_ENV;
  getUser.mockResolvedValue({ data: { user: { id: "8ac1a6f0-6d5a-4c3a-9a8b-1d2e3f4a5b6c" } }, error: null });
  rpc.mockResolvedValue({ data: { organizationId: "b2c3d4e5-6f70-4812-9a3b-4c5d6e7f8091" }, error: null });
  getSignupPricingIntent.mockResolvedValue(null);
  setActiveOrganization.mockResolvedValue(true);
});
afterEach(() => {
  process.env = { ...saved };
  vi.clearAllMocks();
});

describe("resumeClaimedOrganizationAction", () => {
  const intentId = "20000000-0000-4000-8000-000000000001";
  const organizationId = "40000000-0000-4000-8000-000000000001";
  function request(locale = "es-MX") {
    const form = new FormData();
    form.set("lang", locale);
    form.set("intent", intentId);
    return form;
  }

  it.each([["en-US", "/app"], ["es-MX", "/app?lang=es-MX"]])("selects only the verified claim before redirecting %s to readiness", async (locale, next) => {
    getSignupPricingIntent.mockResolvedValue({ organizationId });
    const form = request(locale);
    form.set("organizationId", "40000000-0000-4000-8000-000000000002");
    await expect(resumeClaimedOrganizationAction({ status: "idle" }, form)).rejects.toThrow(`REDIRECT:${next}`);
    expect(getSignupPricingIntent).toHaveBeenCalledExactlyOnceWith(intentId);
    expect(setActiveOrganization).toHaveBeenCalledExactlyOnceWith(organizationId);
    expect(redirect).toHaveBeenCalledExactlyOnceWith(next);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([null, { organizationId: null }])("retains the selected workspace when the actor has no usable claim", async (claim) => {
    getSignupPricingIntent.mockResolvedValue(claim);
    expect(await resumeClaimedOrganizationAction({ status: "idle" }, request())).toEqual({
      status: "error", message: "El espacio de trabajo creado no está disponible",
    });
    expect(setActiveOrganization).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects loss of membership between reading the claim and selecting its workspace", async () => {
    getSignupPricingIntent.mockResolvedValue({ organizationId });
    setActiveOrganization.mockResolvedValue(false);
    expect(await resumeClaimedOrganizationAction({ status: "idle" }, request("en-US"))).toEqual({
      status: "error", message: "The created workspace is unavailable",
    });
    expect(setActiveOrganization).toHaveBeenCalledExactlyOnceWith(organizationId);
    expect(redirect).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("denies ambiguous and malformed intents before consulting membership", async () => {
    const form = request();
    form.append("intent", "20000000-0000-4000-8000-000000000002");
    expect((await resumeClaimedOrganizationAction({ status: "idle" }, form)).status).toBe("error");
    form.set("intent", "unverified");
    expect((await resumeClaimedOrganizationAction({ status: "idle" }, form)).status).toBe("error");
    expect(getSignupPricingIntent).not.toHaveBeenCalled();
    expect(setActiveOrganization).not.toHaveBeenCalled();
  });
});

describe("createOrganizationAction consent binding", () => {
  it("offers the current legal review for a superseded binding without reaching the database", async () => {
    const stale = buildConsentBinding(listArchivedLegalDocuments()).version;
    expect(stale, "the archived binding is not distinguishable from the current one").not.toBe(currentBinding());
    const current = resolveOrganizationConsent({ requirePublished: true });
    if (!current.ok) throw new Error("Published consent did not resolve.");

    const state = await createOrganizationAction({ status: "idle", revision: 2 }, formWith(stale));

    expect(state.status).toBe("consent_changed");
    expect(state.message).toMatch(/changed while you were on this page/i);
    expect(state.revision).toBe(2);
    expect(state.consentReview).toEqual(organizationConsentReview(current.binding));
    expect(state.consentReview?.documents).toHaveLength(2);
    for (const document of state.consentReview?.documents ?? []) {
      expect(document).toMatchObject({ locale: "en-US", state: "published" });
      expect(document).not.toHaveProperty("body");
    }
    // Decisive: the refusal happens before any write, so a stale acceptance cannot create a workspace
    // and then be noticed afterwards.
    expect(rpc).not.toHaveBeenCalled();
    expect(setActiveOrganization).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("records the binding the server resolved for itself, not one supplied by the browser", async () => {
    await expect(createOrganizationAction({ status: "idle" }, formWith(currentBinding()))).rejects.toThrow("REDIRECT:/onboarding/entity");

    expect(rpc).toHaveBeenCalledTimes(1);
    const [command, args] = rpc.mock.calls[0] as [string, Record<string, unknown>];
    expect(command).toBe("create_organization_as_actor");
    // The version persisted on the consent record is the one the registry produced, at the corrected
    // versions, and never a literal.
    expect(args.p_terms_version).toBe(currentBinding());
    expect(args.p_terms_version).toMatch(/^operator_terms@1\.0\.1\+privacy_notice@1\.0\.1#[0-9a-f]{16}$/);
    expect(args.p_terms_version).not.toBe("2026-07-20");
    expect(redirect).toHaveBeenCalledWith("/onboarding/entity");
  });

  it("rejects a version that names the right documents but the wrong content", async () => {
    // A tampered composite hash: the label still reads 1.0.1, so only the exact-match comparison
    // catches it.
    const forged = currentBinding().replace(/#[0-9a-f]{16}$/, "#0123456789abcdef");
    const state = await createOrganizationAction({ status: "idle" }, formWith(forged));

    expect(state.status).toBe("consent_changed");
    expect(state.message).toMatch(/changed while you were on this page/i);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("requires fresh acceptance after Spanish review while preserving the selected workspace geography", async () => {
    const form = formWith(buildConsentBinding(listArchivedLegalDocuments()).version);
    form.set("lang", "es-MX");
    form.set("headquartersCountryCode", "CA");
    form.set("defaultLocale", "fr-CA");
    form.set("defaultTimeZone", "America/Toronto");
    const stale = await createOrganizationAction({ status: "idle" }, form);
    expect(stale).toMatchObject({
      status: "consent_changed",
      message: "Los Términos o el Aviso de Privacidad cambiaron. Revisa y acepta los documentos vigentes antes de continuar.",
      consentReview: { version: currentBinding() },
    });

    form.set("consentVersion", currentBinding());
    form.delete("acceptedTerms");
    expect(await createOrganizationAction(stale, form)).toMatchObject({
      status: "error", message: "Revisa los campos marcados.",
      fieldErrors: { acceptedTerms: ["Acepta los documentos legales enlazados para continuar."] },
    });
    expect(rpc).not.toHaveBeenCalled();
    form.set("acceptedTerms", "on");
    await expect(createOrganizationAction({ status: "idle" }, form)).rejects.toThrow("REDIRECT:/onboarding/entity?lang=es-MX");
    expect(rpc).toHaveBeenCalledExactlyOnceWith("create_organization_as_actor", expect.objectContaining({
      p_terms_version: currentBinding(), p_headquarters_country_code: "CA", p_default_locale: "fr-CA", p_default_time_zone: "America/Toronto",
    }));
    expect(rpc.mock.calls[0][1]).not.toHaveProperty("lang");
  });

  it("carries Spanish to the private rental form without changing the self-managing workspace command", async () => {
    const form = formWith(currentBinding());
    form.set("lang", "es-MX");
    form.set("customerPath", "self_managing");
    await expect(createOrganizationAction({ status: "idle" }, form)).rejects.toThrow("REDIRECT:/app/rentals/new?lang=es-MX");
    expect(rpc).toHaveBeenCalledExactlyOnceWith("create_organization_as_actor", expect.objectContaining({
      p_customer_path: "self_managing", p_default_locale: "en-US", p_terms_version: currentBinding(),
    }));
  });
});

describe("workspace creation failures", () => {
  it.each([
    ["en-US", "We couldn't create your workspace right now. Please try again in a few minutes."],
    ["es-MX", "No pudimos crear tu espacio de trabajo en este momento. Vuelve a intentarlo en unos minutos."],
  ])("shows a plain %s sentence instead of a server configuration error", async (lang, sentence) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    createAdminClient.mockImplementationOnce(() => { throw new Error("No server Supabase credential is configured for project.supabase.co. Set SUPABASE_SECRET_KEY"); });
    const form = formWith(currentBinding());
    form.set("lang", lang);
    const state = await createOrganizationAction({ status: "idle" }, form);
    expect(state).toMatchObject({ status: "error", message: sentence });
    expect(JSON.stringify(state)).not.toMatch(/SUPABASE|credential|requestId/);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it.each(["PLAN_LIMIT_EXCEEDED", "RESOURCE_CONFLICT", "SOMETHING_NEW"])("never shows the raw %s code", async (code) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: code } });
    const state = await createOrganizationAction({ status: "idle" }, formWith(currentBinding()));
    expect(state).toMatchObject({ status: "error", message: "We couldn't create your workspace right now. Please try again in a few minutes." });
    expect(state.message).not.toContain(code);
    error.mockRestore();
  });
});
