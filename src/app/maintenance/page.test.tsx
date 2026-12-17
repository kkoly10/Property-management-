import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ResidentMaintenancePage from "./page";
import ResidentMaintenanceDetailPage from "./[requestId]/page";

const { getWorkspace, getDetail, notFound } = vi.hoisted(() => ({
  getWorkspace: vi.fn(), getDetail: vi.fn(), notFound: vi.fn(() => { throw new Error("Not found"); }),
}));
vi.mock("@/lib/data/maintenance", () => ({
  getResidentMaintenanceWorkspace: getWorkspace, getResidentMaintenanceDetail: getDetail,
}));
vi.mock("next/navigation", () => ({ notFound }));
vi.mock("@/components/living/living-shell", () => ({ LivingShell: ({ children }: { children: React.ReactNode }) => children }));

const id = "10000000-0000-4000-8000-000000000001";
const prior = "10000000-0000-4000-8000-000000000002";
const next = "10000000-0000-4000-8000-000000000003";
const item = {
  maintenanceRequestId: id, residentVisibleStatus: "closed", propertyTimeZone: "America/New_York",
  publicReference: "MR-0100", propertyName: "Casa Dolores", unitCode: "5B", category: "plumbing",
  title: "Original request title", description: "Original request text", createdAt: "2026-07-15T14:20:00Z",
  evidenceCount: 1, preferredTimes: [], accessPermission: null,
};

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("preserves the Spanish history filter and cursor with the exact authorized request", async () => {
  getWorkspace.mockResolvedValue({ mode: "ready", items: [item], summary: { open: 0 }, nextId: next });
  render(await ResidentMaintenancePage({ searchParams: Promise.resolve({ lang: "es-MX", view: "history", after: `history.${prior}` }) }));
  expect(getWorkspace).toHaveBeenCalledExactlyOnceWith("history", prior);
  expect(screen.getByRole("region", { name: "Tus solicitudes de mantenimiento" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Historial" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Historial" })).toHaveAttribute("href", "/maintenance?view=history&lang=es-MX");
  expect(screen.getByRole("link", { name: /Original request title/ })).toHaveAttribute("href", `/maintenance/${id}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Página siguiente" }))
    .toHaveAttribute("href", `/maintenance?view=history&lang=es-MX&after=history.${next}`);
  expect(screen.getByText("Casa Dolores · Unidad 5B · Plomería")).toBeVisible();
  expect(screen.getByText("Cerrada")).toBeVisible();
});

it("renders the exact scheduled visit in Spanish while preserving its UTC source", async () => {
  const start = "2026-07-15T14:20:00Z";
  const end = "2026-07-15T15:20:00Z";
  getDetail.mockResolvedValue({ mode: "ready", item: { ...item, residentVisibleStatus: "scheduled" }, scheduledVisit: { start, end } });
  render(await ResidentMaintenanceDetailPage({ params: Promise.resolve({ requestId: id }), searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(getDetail).toHaveBeenCalledExactlyOnceWith(id);
  expect(screen.getByRole("link", { name: "Solicitudes" })).toHaveAttribute("href", "/maintenance?lang=es-MX");
  expect(screen.getByRole("region", { name: "Visita programada" }).querySelector("time"))
    .toHaveAttribute("datetime", start);
  expect(screen.getByRole("region", { name: "Visita programada" })).toHaveTextContent(/10:20.*11:20/);
  expect(screen.getByText("Original request text")).toBeVisible();
});

it("keeps an unavailable exact request behind the same not found response", async () => {
  getDetail.mockResolvedValue({ mode: "ready" });
  await expect(ResidentMaintenanceDetailPage({
    params: Promise.resolve({ requestId: id }), searchParams: Promise.resolve({ lang: "es-MX" }),
  })).rejects.toThrow("Not found");
  expect(getDetail).toHaveBeenCalledExactlyOnceWith(id);
  expect(notFound).toHaveBeenCalledOnce();
});
