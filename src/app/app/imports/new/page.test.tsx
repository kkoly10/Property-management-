import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ImportSourcePage } from "@/lib/data/imports";
import { importSourceMimeTypes } from "@/lib/imports/source-mime";
import NewImportPage from "./page";

const { sourcePage, activeOrganization } = vi.hoisted(() => ({
  sourcePage: vi.fn<typeof import("@/lib/data/imports").getImportSourcePage>(), activeOrganization: vi.fn(),
}));
vi.mock("@/lib/data/imports", () => ({ getImportSourcePage: sourcePage }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const organizationId = "a0000000-0000-4000-8000-000000000001";
const sourceId = "a0000000-0000-4000-8000-000000000002";
const nextId = "a0000000-0000-4000-8000-000000000003";
const source = {
  id: sourceId, title: "Portfolio file", filename: "portfolio.xlsx",
  versionId: "a0000000-0000-4000-8000-000000000004", versionNumber: 4,
};
const ready: ImportSourcePage = { mode: "ready", organizationId, items: [source], nextId: null, invalidCursor: false };

beforeEach(() => { vi.clearAllMocks(); activeOrganization.mockResolvedValue(organizationId); });
afterEach(cleanup);

it.each([
  { lang: undefined, submit: "Upload spreadsheet securely", file: "CSV or Excel file", recheck: "Check for scanned spreadsheets", start: "Start import" },
  { lang: "es-MX", submit: "Sube la hoja de cálculo de forma segura", file: "Archivo CSV o Excel", recheck: "Busca hojas de cálculo que pasaron el análisis", start: "Inicia la importación" },
])("offers a same-page spreadsheet upload and recheck when there are no scanned sources ($lang)", async ({ lang, submit, file, recheck, start }) => {
  sourcePage.mockResolvedValue({ ...ready, items: [] });
  render(await NewImportPage({ searchParams: Promise.resolve({ lang }) }));
  expect(sourcePage).toHaveBeenCalledExactlyOnceWith(organizationId, null, null);
  expect(screen.getByLabelText(file)).toHaveAttribute("accept", importSourceMimeTypes.join(","));
  expect(screen.queryByLabelText("Document type")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Location")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: submit })).toBeEnabled();
  const recheckForm = screen.getByRole<HTMLButtonElement>("button", { name: recheck }).form!;
  expect(recheckForm).toHaveAttribute("method", "get");
  expect(recheckForm).toHaveAttribute("action", "/app/imports/new");
  expect(new FormData(recheckForm).get("lang")).toBe(lang ?? null);
  expect(screen.getByRole("button", { name: start })).toBeDisabled();
});

it.each(["setup", "error"] as const)("keeps upload and import unavailable when source access is %s", async (mode) => {
  sourcePage.mockResolvedValue({ ...ready, mode, items: [] });
  render(await NewImportPage({ searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(screen.queryByLabelText("Archivo CSV o Excel")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Inicia la importación" })).toBeDisabled();
});

it("pages eligible sources in Mexican Spanish and only sends the active organization and validated cursor", async () => {
  sourcePage.mockResolvedValue({ ...ready, nextId });
  render(await NewImportPage({ searchParams: Promise.resolve({ lang: "es-MX", after: `eligible.${sourceId}` }) }));
  expect(sourcePage).toHaveBeenCalledExactlyOnceWith(organizationId, sourceId, null);
  expect(screen.getByRole("navigation", { name: "Páginas de archivos de origen" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Archivos anteriores" })).toHaveAttribute("href", `/app/imports/new?lang=es-MX&after=eligible.${nextId}`);
  expect(screen.getByRole("link", { name: "Archivos más recientes" })).toHaveAttribute("href", "/app/imports/new?lang=es-MX");
});

it("preselects one exact authorized source and recovers to the localized list", async () => {
  sourcePage.mockResolvedValue(ready);
  render(await NewImportPage({ searchParams: Promise.resolve({ lang: "es-MX", sourceDocumentId: sourceId, after: `eligible.${nextId}` }) }));
  expect(sourcePage).toHaveBeenCalledExactlyOnceWith(organizationId, null, sourceId);
  expect(screen.getByLabelText("Hoja de cálculo aprobada por el análisis")).toHaveValue(sourceId);
  expect(screen.getByText("Última versión disponible: 4")).toBeVisible();
  expect(screen.getByRole("link", { name: "Explora los archivos de origen" })).toHaveAttribute("href", "/app/imports/new?lang=es-MX");
});

it("keeps a missing exact selection separate from the empty workspace upload guidance", async () => {
  sourcePage.mockResolvedValue({ ...ready, items: [] });
  render(await NewImportPage({ searchParams: Promise.resolve({ sourceDocumentId: sourceId }) }));
  expect(screen.getByRole("alert")).toHaveTextContent("This spreadsheet is unavailable for import");
  expect(screen.getByRole("button", { name: "Start import" })).toBeDisabled();
  expect(screen.queryByText("No scanned spreadsheet is ready")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Upload spreadsheet securely" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Browse sources" })).toHaveAttribute("href", "/app/imports/new");
});

it("does not replace an invalid cursor with selectable results from the first page", async () => {
  sourcePage.mockResolvedValue(ready);
  render(await NewImportPage({ searchParams: Promise.resolve({ after: `invalid.${nextId}` }) }));
  expect(sourcePage).toHaveBeenCalledExactlyOnceWith(organizationId, null, null);
  expect(screen.getByRole("alert")).toHaveTextContent("This page of sources is unavailable");
  expect(screen.queryByRole("option", { name: /Portfolio file/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Upload spreadsheet securely" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Newest sources" })).toHaveAttribute("href", "/app/imports/new");
});
