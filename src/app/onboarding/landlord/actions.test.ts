import { beforeEach, expect, it, vi } from "vitest";
import { initialActionState } from "@/lib/actions/state";
import { selectOrganization } from "@/lib/organization/actions";
import { selectRentalWorkspaceAction } from "./actions";

const { cookies, set, rpc, revalidate, redirect } = vi.hoisted(() => ({
  cookies: vi.fn(), set: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(), redirect: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies }));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const requested = "31000000-0000-0000-0000-000000000001";
const anotherRental = { organizationId: "31000000-0000-4000-8000-000000000002", customerPath: "self_managing" };
const professional = { organizationId: requested, customerPath: "property_manager" };
const requestedRental = { organizationId: requested, customerPath: "self_managing" };

function selection(locale: string, id = requested) {
  const form = new FormData();
  form.set("lang", locale);
  form.set("organizationId", id);
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  cookies.mockResolvedValue({ set });
  redirect.mockImplementation((href: string) => { throw new Error(`REDIRECT:${href}`); });
});

it.each([
  { locale: "es-MX", rows: [anotherRental], message: "El espacio de trabajo de rentas seleccionado no está disponible." },
  { locale: "en-US", rows: [anotherRental, professional], message: "The selected rental workspace is unavailable." },
])("declines an unavailable rental choice without switching to another eligible workspace ($locale)", async ({ locale, rows, message }) => {
  rpc.mockResolvedValue({ data: { organizations: rows }, error: null });

  expect(await selectRentalWorkspaceAction(initialActionState, selection(locale))).toEqual({ status: "error", message });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("list_operator_organizations");
  expect(cookies).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
  expect(redirect).not.toHaveBeenCalled();
});

it("returns the same failure when the live memberships cannot be checked", async () => {
  rpc.mockRejectedValue(new Error("internal membership access details"));

  expect(await selectRentalWorkspaceAction(initialActionState, selection("es-MX"))).toEqual({
    status: "error", message: "El espacio de trabajo de rentas seleccionado no está disponible.",
  });
  expect(set).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
  expect(redirect).not.toHaveBeenCalled();
});

it("refuses to choose when more than one rental workspace was submitted", async () => {
  const form = selection("en-US");
  form.append("organizationId", anotherRental.organizationId);

  expect(await selectRentalWorkspaceAction(initialActionState, form)).toEqual({
    status: "error", message: "The selected rental workspace is unavailable.",
  });
  expect(rpc).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(redirect).not.toHaveBeenCalled();
});

it.each([["en-US", "/app/rentals"], ["es-MX", "/app/rentals?lang=es-MX"]])("selects only the requested live rental and opens its %s route", async (locale, href) => {
  rpc.mockResolvedValue({ data: { organizations: [anotherRental, requestedRental] }, error: null });

  await expect(selectRentalWorkspaceAction(initialActionState, selection(locale))).rejects.toThrow(`REDIRECT:${href}`);
  expect(set).toHaveBeenCalledExactlyOnceWith("crecy_active_organization", requested, expect.objectContaining({ httpOnly: true, path: "/" }));
  expect(revalidate).toHaveBeenCalledExactlyOnceWith("/", "layout");
});

it("leaves professional choices available in the generic organization switcher", async () => {
  rpc.mockResolvedValue({ data: { organizations: [anotherRental, professional] }, error: null });

  await selectOrganization(selection("en-US"));
  expect(set).toHaveBeenCalledExactlyOnceWith("crecy_active_organization", requested, expect.objectContaining({ httpOnly: true, path: "/" }));
  expect(redirect).not.toHaveBeenCalled();
});
