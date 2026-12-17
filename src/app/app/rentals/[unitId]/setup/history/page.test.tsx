import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LeaseSetupHistoryPage from "./page";

const { configured, context, rpc } = vi.hoisted(() => ({ configured: vi.fn(), context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: configured }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const unitId = "80000000-0000-4000-8000-000000000008";
const setupId = "10000000-0000-4000-8000-000000000002";
const afterId = "10000000-0000-4000-8000-000000000003";
const setup = `/app/rentals/${unitId}/setup`;
const history = `${setup}/history`;
const item = { setupId, householdName: "Synthetic household", startDate: "2026-12-23", possessionStatus: "scheduled" };
const open = (query: { after?: string | string[]; lang?: string }) => LeaseSetupHistoryPage({
  params: Promise.resolve({ unitId }), searchParams: Promise.resolve(query),
});

beforeEach(() => {
  vi.resetAllMocks();
  configured.mockReturnValue({ url: "http://127.0.0.1:55681" });
  context.mockResolvedValue({ state: "active", active: { organizationId, customerPath: "self_managing" } });
});
afterEach(cleanup);

it("retains Mexican Spanish, the exact case and the scoped continuation", async () => {
  rpc.mockResolvedValue({ data: { total: 26, items: [item], nextId: setupId } });
  render(await open({ lang: "es-MX", after: `history.${afterId}` }));
  const heading = screen.getByRole("heading", { name: "Historial de la renta" });
  expect(heading.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("26 registros de renta")).toBeVisible();
  const list = screen.getByRole("list", { name: "Registros de renta" });
  expect(within(list).getByRole("link", { name: /Synthetic household.*Programada/ })).toHaveAttribute("href", `${setup}?setupId=${setupId}&lang=es-MX`);
  expect(screen.getByRole("link", { name: "Volver a la configuración de la renta" })).toHaveAttribute("href", `${setup}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Primera página" })).toHaveAttribute("href", `${history}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Página siguiente" })).toHaveAttribute("href", `${history}?view=history&after=history.${setupId}&lang=es-MX`);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_homeowner_lease_episode_history", {
    p_organization_id: organizationId, p_unit_id: unitId, p_after_setup_id: afterId, p_limit: 25,
  });
});

it("recovers from a malformed cursor without reading or exposing a fallback page", async () => {
  rpc.mockResolvedValue({ error: { code: "22023", message: "INVALID_EPISODE_PAGE" }, data: { total: 1, items: [item], nextId: null } });
  render(await open({ lang: "es-MX", after: [`history.${afterId}`, "malformed"] }));
  expect(screen.getByRole("alert")).toHaveTextContent("Esta página del historial de la renta no está disponible.");
  expect(screen.getByRole("link", { name: "Volver a la primera página" })).toHaveAttribute("href", `${history}?lang=es-MX`);
  expect(screen.queryByText(item.householdName)).toBeNull();
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_homeowner_lease_episode_history", {
    p_organization_id: organizationId, p_unit_id: unitId, p_after_setup_id: null, p_limit: 0,
  });
});

it("keeps the English default and the existing case link", async () => {
  rpc.mockResolvedValue({ data: { total: 1, items: [item], nextId: null } });
  render(await open({}));
  expect(screen.getByRole("heading", { name: "Rental history" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Synthetic household.*scheduled/ })).toHaveAttribute("href", `${setup}?setupId=${setupId}`);
});

it("localizes the disconnected history without showing saved cases", async () => {
  configured.mockReturnValue(null);
  render(await open({ lang: "es-MX" }));
  expect(screen.getByRole("heading", { name: "No hay registros de renta" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver a la configuración de la renta" })).toHaveAttribute("href", `${setup}?lang=es-MX`);
  expect(rpc).not.toHaveBeenCalled();
});
