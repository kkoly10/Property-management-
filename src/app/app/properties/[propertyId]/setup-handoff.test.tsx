import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PropertyPage from "./page";

const mocks = vi.hoisted(() => ({ context: vi.fn(), detail: vi.fn(), notFound: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/data/living-community", () => ({ getOperatorLivingCommunityProfile: async () => ({ mode: "unavailable" }) }));
vi.mock("@/lib/data/property-workspace", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/data/property-workspace")>(), getPropertyWorkspace: mocks.detail,
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("./living-community-form", () => ({ LivingCommunityForm: () => null }));
vi.mock("./scheduled-reservation-start", () => ({ ScheduledReservationStart: () => null }));
vi.mock("../unit-form", () => ({ UnitForm: () => null }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const propertyId = "10000000-0000-4000-8000-000000000003";
const anotherId = "10000000-0000-4000-8000-000000000004";
const professional = { organizationId, customerPath: "property_manager", roleCode: "org_owner" };
const workspace = {
  property: { id: propertyId, organizationId, name: "Ontario property", propertyType: "multifamily", countryCode: "CA",
    addressLine1: "34 Sample Avenue", timeZone: "America/Toronto", status: "draft", currencyCode: "CAD", bookName: "Ontario book", unitCount: 0 },
  units: { items: [], total: 0, nextId: anotherId, invalidCursor: false }, tenancies: null,
};

type Query = Awaited<Parameters<typeof PropertyPage>[0]["searchParams"]>;
const page = (query: Query) => PropertyPage({ params: Promise.resolve({ propertyId }), searchParams: Promise.resolve(query) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: professional });
  mocks.detail.mockResolvedValue({ mode: "ready", workspace });
  mocks.notFound.mockImplementation(() => { throw new Error("Property not found"); });
});

afterEach(cleanup);

it("offers the localized handoff for the exact property and retains it when paging the detail", async () => {
  render(await page({ fromSetup: "1", lang: "es-MX" }));

  const link = screen.getByRole("link", { name: "Continúa al centro de operaciones" });
  expect(link).toHaveAttribute("href", `/app?propertyId=${propertyId}&lang=es-MX`);
  expect(link.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("Los detalles de la propiedad están en inglés.")).toBeVisible();
  const href = screen.getByRole("link", { name: "Next page" }).getAttribute("href")!;
  const next = new URL(href, "https://example.test");
  expect(next.pathname).toBe(`/app/properties/${propertyId}`);
  expect(next.searchParams.get("fromSetup")).toBe("1");
  expect(next.searchParams.get("lang")).toBe("es-MX");
});

it("uses English for ambiguous presentation language on a valid handoff", async () => {
  render(await page({ fromSetup: "1", lang: ["es-MX", "en-US"] }));
  expect(screen.getByRole("link", { name: "Continue to command center" })).toHaveAttribute("href", `/app?propertyId=${propertyId}`);
});

it.each([
  { label: "an ordinary property detail", query: { lang: "es-MX" }, mode: "ready", active: professional },
  { label: "an ambiguous setup hint", query: { fromSetup: ["1", "1"] }, mode: "ready", active: professional },
  { label: "a disconnected sample", query: { fromSetup: "1" }, mode: "setup", active: professional },
  { label: "another active workspace", query: { fromSetup: "1" }, mode: "ready", active: { ...professional, organizationId: anotherId } },
  { label: "a self-managing workspace", query: { fromSetup: "1" }, mode: "ready", active: { ...professional, customerPath: "self_managing" } },
])("leaves $label unchanged", async ({ query, mode, active }) => {
  mocks.context.mockResolvedValue({ state: "active", active });
  mocks.detail.mockResolvedValue({ mode, workspace });
  render(await page(query));

  expect(screen.getByRole("heading", { name: "Ontario property" })).toBeVisible();
  expect(screen.queryByRole("link", { name: /command center|centro de operaciones/ })).not.toBeInTheDocument();
});
