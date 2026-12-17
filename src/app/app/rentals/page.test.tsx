import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getRentalWorkspace, type RentalWorkspace } from "@/lib/data/homeowner-rentals";
import RentalsPage from "./page";

vi.mock("@/lib/data/homeowner-rentals", () => ({ getRentalWorkspace: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(path); } }));
afterEach(cleanup);

const workspace: RentalWorkspace = {
  mode: "ready", actorId: "fixture-landlord",
  organization: { organizationId: "b1000000-0000-4000-8000-000000000001", displayName: "Rental workspace", slug: "rentals",
    roleCode: "org_owner", customerPath: "self_managing" },
  properties: [], books: [], units: [], tenancies: [],
};

it.each([
  { lang: "es-MX", label: "Agrega una renta", locale: "es-MX", destination: "/app/rentals/new?lang=es-MX" },
  { lang: undefined, label: "Add a rental", locale: "en-US", destination: "/app/rentals/new" },
  { lang: ["es-MX", "en-US"], label: "Add a rental", locale: "en-US", destination: "/app/rentals/new" },
])("opens private rental setup in the normalized language ($lang)", async ({ lang, label, locale, destination }) => {
  vi.mocked(getRentalWorkspace).mockResolvedValue(workspace);

  render(await RentalsPage({ searchParams: Promise.resolve({ lang }) }));

  const setup = screen.getByRole("link", { name: label });
  expect(setup).toHaveAttribute("lang", locale);
  expect(setup).toHaveAttribute("href", destination);
});

it("still returns to workspace selection when this rental workspace is unavailable", async () => {
  vi.mocked(getRentalWorkspace).mockResolvedValue({ ...workspace, mode: "unavailable", organization: null });
  await expect(RentalsPage({ searchParams: Promise.resolve({ lang: "es-MX" }) })).rejects.toThrow(/^\/app$/);
});

it("reopens the exact private rental from the Spanish overview", async () => {
  const unit = { id: "b1000000-0000-4000-8000-000000000002", property_id: "b1000000-0000-4000-8000-000000000003",
    unit_code: "Departamento 2", unit_type: null, bedrooms: 1, bathrooms: 1, rental_details: {} };
  vi.mocked(getRentalWorkspace).mockResolvedValue({ ...workspace, units: [unit] });

  render(await RentalsPage({ searchParams: Promise.resolve({ lang: "es-MX" }) }));

  expect(screen.getByRole("heading", { name: "Todas tus rentas en un solo lugar" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: /Departamento 2/ })).toHaveAttribute("href", `/app/rentals/${unit.id}?lang=es-MX`);
  expect(screen.getByText("Lista para agregar un inquilino")).toBeVisible();
});
