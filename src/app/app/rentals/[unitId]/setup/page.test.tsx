import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { activationFixture, leaseFixture, leaseOrg, leaseUnit } from "@/lib/validation/homeowner-lease.fixture";

const services = vi.hoisted(() => ({ workspace: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/data/homeowner-rentals", () => ({ getRentalWorkspace: services.workspace }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: services.rpc }) }));
vi.mock("@/lib/data/leasing", () => ({ getResidentDirectory: vi.fn() }));
vi.mock("next/navigation", async (load) => ({
  ...await load<typeof import("next/navigation")>(),
  useRouter: () => ({ replace: vi.fn() }),
}));

import HomeownerLeaseSetupPage from "./page";

const initial = { ...leaseFixture(), currency: "CAD" };
const workspace = {
  mode: "ready",
  organization: { organizationId: leaseOrg, customerPath: "self_managing" },
  units: [{ id: leaseUnit, unit_code: "Exact rental" }],
};
const params = Promise.resolve({ unitId: leaseUnit });

beforeEach(() => {
  vi.resetAllMocks();
  services.workspace.mockResolvedValue(workspace);
  services.rpc.mockResolvedValue({ data: initial, error: null });
});
afterEach(cleanup);

it("shows the Spanish existing-renter form and a same-rental return without changing scoped data", async () => {
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang: "es-MX", setupId: initial.setupId! }) }));
  const heading = screen.getByRole("heading", { name: "Registra una renta con contrato firmado" });
  expect(heading.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText(/Exact rental · CAD/)).toBeVisible();
  expect(screen.getByLabelText("Nombre — inquilino 1")).toHaveValue("Jamie");
  expect(screen.getByRole("link", { name: "Volver a mi renta" })).toHaveAttribute("href", `/app/rentals/${leaseUnit}?lang=es-MX`);
  expect(services.rpc).toHaveBeenCalledExactlyOnceWith("get_homeowner_lease_episode", {
    p_organization_id: leaseOrg, p_unit_id: leaseUnit, p_setup_id: initial.setupId,
    p_application_id: null, p_new: false,
  });
});

it.each([[undefined], ["fr-CA"], [["es-MX", "en-US"]]])("preserves English default for %j", async (lang) => {
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang }) }));
  expect(screen.getByRole("heading", { name: "Record a signed rental" }).closest("[lang]")).toHaveAttribute("lang", "en-US");
  expect(screen.getByRole("link", { name: "Back to my rental" })).toHaveAttribute("href", `/app/rentals/${leaseUnit}`);
});

it("retries an unreadable Spanish draft at the exact selector without offering to write a new one", async () => {
  services.rpc.mockResolvedValue({ data: null, error: { message: "temporarily unavailable" } });
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang: "es-MX", setupId: initial.setupId! }) }));
  expect(screen.getByRole("alert")).toHaveTextContent("No se pudo cargar esta configuración.");
  expect(screen.getByRole("link", { name: "Vuelve a cargar esta configuración" }))
    .toHaveAttribute("href", `/app/rentals/${leaseUnit}/setup?setupId=${initial.setupId}&lang=es-MX`);
  expect(screen.queryByRole("button", { name: "Guarda el borrador" })).toBeNull();
});

it("links the Spanish setup to the same rental history and preserves the exact previous selector", async () => {
  const previousId = "10000000-0000-4000-8000-000000000010";
  services.rpc.mockResolvedValue({ data: { ...initial, previousSetups: [{
    setupId: previousId, householdName: "Otro hogar", startDate: "2026-12-22", possessionStatus: "closed",
  }] }, error: null });
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(screen.getByRole("link", { name: "Consultar el historial de la renta" }))
    .toHaveAttribute("href", `/app/rentals/${leaseUnit}/setup/history?lang=es-MX`);
  expect(screen.getByRole("link", { name: /Otro hogar.*Cerrada/ }))
    .toHaveAttribute("href", `/app/rentals/${leaseUnit}/setup?setupId=${previousId}&lang=es-MX`);
});

it.each([
  { lang: "es-MX", label: "Registra otra renta con contrato firmado", query: "new=1&lang=es-MX" },
  { lang: undefined, label: "Record another tenancy", query: "new=1" },
])("opens an exact new signed setup from the receipt in $label", async ({ lang, label, query }) => {
  services.rpc.mockResolvedValue({ data: { ...initial, status: "activated", result: activationFixture() }, error: null });
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang, setupId: initial.setupId! }) }));
  expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", `/app/rentals/${leaseUnit}/setup?${query}`);
});

it("does not offer the landlord's repeat setup on a professional application receipt", async () => {
  services.workspace.mockResolvedValue({ ...workspace, canPrepareApplication: true,
    organization: { ...workspace.organization, customerPath: "property_manager" } });
  services.rpc.mockResolvedValue({ data: { ...initial, status: "activated", result: activationFixture() }, error: null });
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang: "es-MX", setupId: initial.setupId! }) }));
  expect(screen.getByRole("link", { name: "Return to applications" })).toHaveAttribute("href", `/app/rentals/${leaseUnit}/applications`);
  expect(screen.queryByRole("link", { name: /Record another tenancy|Registra otra renta/ })).toBeNull();
  expect(screen.queryByRole("link", { name: "Review move-in handover" })).toBeNull();
});

it.each(["active", "scheduled", "closed"] as const)("links only eligible Spanish receipts to the exact move-in when %s", async (possessionStatus) => {
  const result = { ...activationFixture(), possessionStatus };
  services.rpc.mockResolvedValue({ data: { ...initial, status: "activated", result, possessionStatus }, error: null });
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang: "es-MX", setupId: initial.setupId! }) }));
  const handover = screen.queryByRole("link", { name: "Revisa la entrega de llaves" });
  if (possessionStatus === "closed") expect(handover).toBeNull();
  else expect(handover).toHaveAttribute("href", `/app/tenancies/${result.tenancyId}/move-in?lang=es-MX#physical-handover`);
});
