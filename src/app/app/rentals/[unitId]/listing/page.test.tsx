import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ workspace: vi.fn(), intake: vi.fn() }));
vi.mock("@/lib/data/rental-listings", () => ({ getRentalListingWorkspace: mocks.workspace }));
vi.mock("@/lib/rental-evidence/http", () => ({ getRentalEvidenceIntakeStatus: mocks.intake }));
vi.mock("next/navigation", async (load) => ({
  ...await load<typeof import("next/navigation")>(),
  useRouter: () => ({ refresh: vi.fn() }),
}));

import RentalListingManagementPage from "./page";

const unitId = "92000000-0000-4000-8000-000000000092";
const workspace = {
  mode: "ready", organizationId: "91000000-0000-4000-8000-000000000091",
  unitId, unitName: "Exact rental", currencyCode: "CAD", canApply: true, listing: null, photos: [],
};
const params = Promise.resolve({ unitId });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.workspace.mockResolvedValue(workspace);
  mocks.intake.mockResolvedValue(null);
});
afterEach(cleanup);

it("opens the exact Spanish listing editor using the rental currency and return path", async () => {
  mocks.intake.mockResolvedValue("no_policy");
  render(await RentalListingManagementPage({ params, searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(mocks.workspace).toHaveBeenCalledExactlyOnceWith(unitId);
  expect(mocks.intake).toHaveBeenCalledExactlyOnceWith(workspace.organizationId, unitId);
  expect(screen.getByRole("heading", { name: "Prepara un anuncio para tu renta" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: "Volver a mi renta" })).toHaveAttribute("href", `/app/rentals/${unitId}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Ver solicitudes verificadas (en inglés)" })).toHaveAttribute("href", `/app/rentals/${unitId}/applications`);
  const intake = within(screen.getByRole("region", { name: "Recepción de solicitudes" }));
  expect(intake.getByText("Solo datos de contacto y mudanza")).toBeVisible();
  expect(intake.getByText("Para recibir documentos privados se necesita una política aprobada para esta propiedad.")).toBeVisible();
  expect(screen.getByLabelText("Título del anuncio")).toHaveValue("Exact rental");
  expect(screen.getByLabelText("Renta mensual (CAD)")).toHaveValue("");
  expect(screen.queryByRole("button", { name: "Publica el enlace para compartir" })).toBeNull();
});

it.each([
  { lang: undefined, canApply: true, back: "Back to my rental" },
  { lang: "fr-CA", canApply: true, back: "Back to my rental" },
  { lang: ["es-MX", "en-US"], canApply: true, back: "Back to my rental" },
  { lang: "es-MX", canApply: false, back: "Back to unit leasing" },
])("keeps the English fallback for $lang and landlord access $canApply", async ({ lang, canApply, back }) => {
  mocks.workspace.mockResolvedValue({ ...workspace, canApply });
  render(await RentalListingManagementPage({ params, searchParams: Promise.resolve({ lang }) }));
  expect(screen.getByRole("heading", { name: "Find a renter without waiting for marketplace traffic" })).toBeVisible();
  expect(screen.getByRole("link", { name: back })).toHaveAttribute("href", `/app/rentals/${unitId}`);
  if (!canApply) {
    expect(mocks.intake).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Application requirements" })).toBeNull();
  }
});

it("offers a same-rental Spanish reload after an unavailable workspace read and withholds the editor", async () => {
  mocks.workspace.mockResolvedValue({ ...workspace, mode: "error" });
  render(await RentalListingManagementPage({ params, searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(screen.getByRole("alert")).toHaveTextContent("No se pudo cargar este editor de anuncios.");
  expect(screen.getByRole("link", { name: "Vuelve a cargar el anuncio" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}/listing?lang=es-MX`);
  expect(screen.queryByRole("button", { name: "Guarda el borrador" })).toBeNull();
});
