import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CreateImportForm } from "./create-import-form";
import { ImportWorkflow } from "./[importJobId]/import-workflow";
import { importTypes } from "@/lib/validation/imports";
import { SPANISH_IMPORT_HEADINGS, SPANISH_IMPORT_HINTS, SPANISH_IMPORT_TYPES } from "./import-copy";

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const documentId = "10000000-0000-4000-8000-000000000002";
const jobId = "10000000-0000-4000-8000-000000000003";
const versionId = "10000000-0000-4000-8000-000000000004";
const sources = [{ id: documentId, title: "File submitted by operator", filename: "first-portfolio.csv", versionId, versionNumber: 12 }];

beforeEach(() => vi.clearAllMocks());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("provides distinct labels, hints and headings for every existing import type", () => {
  for (const copy of [SPANISH_IMPORT_TYPES, SPANISH_IMPORT_HINTS, SPANISH_IMPORT_HEADINGS]) {
    expect(Object.keys(copy).sort()).toEqual([...importTypes].sort());
    expect(new Set(Object.values(copy)).size).toBe(importTypes.length);
  }
});

it("localizes source validation without changing the organization, document, or import type sent to the API", async () => {
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ importJobId: jobId }) });
  vi.stubGlobal("fetch", fetcher);
  render(<CreateImportForm organizationId={organizationId} sources={sources} disabled={false} locale="es-MX" />);
  const source = screen.getByLabelText("Hoja de cálculo aprobada por el análisis");
  const submit = screen.getByRole("button", { name: "Inicia la importación" });
  fireEvent.click(submit);
  expect(screen.getByRole("alert")).toHaveFocus();
  expect(source).toHaveAccessibleDescription(/Selecciona una hoja de cálculo/);
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.change(source, { target: { value: documentId } });
  expect(source).toHaveDisplayValue("File submitted by operator — first-portfolio.csv");
  expect(screen.getByText("Última versión disponible: 12")).toBeVisible();
  expect(screen.getByRole("link", { name: "Abre solo este archivo" })).toHaveAttribute("href", `/app/imports/new?lang=es-MX&sourceDocumentId=${documentId}`);
  fireEvent.click(submit);
  await waitFor(() => expect(push).toHaveBeenCalledExactlyOnceWith(`/app/imports/${jobId}?lang=es-MX`));
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/v1/imports", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": expect.stringMatching(/^[0-9a-f-]{36}$/) },
    body: JSON.stringify({ organizationId, importType: "portfolio", sourceDocumentId: documentId }),
  });
});

it("preserves the chosen import type across pages and resets an option absent on the next page", () => {
  const view = render(<CreateImportForm organizationId={organizationId} sources={sources} disabled={false} />);
  fireEvent.change(screen.getByLabelText("Import type"), { target: { value: "leases" } });
  fireEvent.change(screen.getByLabelText("Scanned spreadsheet source"), { target: { value: documentId } });
  expect(screen.getByText("Latest eligible version: 12")).toBeVisible();
  view.rerender(<CreateImportForm organizationId={organizationId} sources={[]} disabled={false} />);
  expect(screen.getByLabelText("Import type")).toHaveValue("leases");
  expect(screen.getByLabelText("Scanned spreadsheet source")).toHaveValue("");
  expect(screen.queryByText("Latest eligible version: 12")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start import" })).toBeDisabled();
});

it("keeps headers, mapping keys, accounting date locale and commit receipt exact in Spanish", async () => {
  const hash = "a".repeat(64);
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ status: "ready" }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ status: "completed" }) });
  vi.stubGlobal("fetch", fetcher);
  const mapping = { propertyName: "Property Name", propertyType: "Building Kind" };
  const options = { dedupeMode: "review", dateLocale: "en-CA" } as const;
  const view = render(<ImportWorkflow jobId={jobId} importType="portfolio" headers={Object.values(mapping)} currentMapping={mapping}
    currentOptions={options} status="mapping" validationHash={null} disabled={false} locale="es-MX" />);
  expect(screen.getByLabelText("Nombre de la propiedad *")).toHaveDisplayValue("Property Name");
  expect(screen.getByRole("button", { name: "Guarda todo el lote" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Valida las filas" }));
  await screen.findByText("Todas las filas son válidas. Revisa los totales antes de guardar el lote.");
  expect(fetcher).toHaveBeenNthCalledWith(1, `/api/v1/imports/${jobId}/validate`, expect.objectContaining({
    body: JSON.stringify({ mapping, options }),
  }));
  view.rerender(<ImportWorkflow jobId={jobId} importType="portfolio" headers={Object.values(mapping)} currentMapping={mapping}
    currentOptions={options} status="ready" validationHash={hash} disabled={false} locale="es-MX" />);
  expect(screen.getByText(hash)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Guarda todo el lote" }));
  await screen.findByText("Se guardó el lote completo.");
  expect(fetcher).toHaveBeenNthCalledWith(2, `/api/v1/imports/${jobId}/commit`, expect.objectContaining({
    body: JSON.stringify({ expectedValidationHash: hash }),
  }));
});

it("shows the Spanish plan error and keeps the same validation receipt available to retry", async () => {
  const hash = "a".repeat(64);
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: false, json: async () => ({
    error: "A current plan with full import is required. The validation receipt is still available.",
  }) }).mockResolvedValueOnce({ ok: true, json: async () => ({ status: "completed" }) });
  vi.stubGlobal("fetch", fetcher);
  const mapping = { propertyName: "Property" };
  render(<ImportWorkflow jobId={jobId} importType="combined" headers={["Property"]} currentMapping={mapping}
    currentOptions={{ dedupeMode: "strict", dateLocale: "en-US" }} status="ready" validationHash={hash} disabled={false} locale="es-MX" />);
  const commit = screen.getByRole("button", { name: "Guarda todo el lote" });
  fireEvent.click(commit);
  await screen.findByText("Necesitas un plan vigente que incluya la importación completa. El comprobante de validación sigue disponible.");
  expect(screen.getByText(hash)).toBeVisible();
  expect(commit).toBeEnabled();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(commit);
  await screen.findByText("Se guardó el lote completo.");
  expect(fetcher.mock.calls).toEqual(Array.from({ length: 2 }, () => [`/api/v1/imports/${jobId}/commit`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedValidationHash: hash }),
  }]));
});

it("waits for saved validation after changing mapped columns or options", async () => {
  const firstHash = "a".repeat(64);
  const nextHash = "b".repeat(64);
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: "ready" }) });
  vi.stubGlobal("fetch", fetcher);
  const required = { propertyName: "Property", addressLine1: "Address", countryCode: "Country" };
  const headers = [...Object.values(required), "City"];
  const initialOptions = { dedupeMode: "strict", dateLocale: "en-CA" } as const;
  const workflow = (currentMapping: Record<string, string>, options: { dedupeMode: "strict" | "review"; dateLocale: string }, hash: string) =>
    <ImportWorkflow jobId={jobId} importType="portfolio" headers={headers} currentMapping={currentMapping}
      currentOptions={options} status="ready" validationHash={hash} disabled={false} />;
  const view = render(workflow({ ...required, locality: "City" }, initialOptions, firstHash));
  const commit = screen.getByRole("button", { name: "Commit atomically" });
  const city = screen.getByLabelText("City / locality");
  const duplicateHandling = screen.getByLabelText("Duplicate handling");
  expect(commit).toBeEnabled();

  fireEvent.change(city, { target: { value: "" } });
  expect(commit).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Validate again before committing.");
  expect(screen.getByText(firstHash)).toBeVisible();
  fireEvent.click(commit);
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Validate again" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(`/api/v1/imports/${jobId}/validate`, expect.objectContaining({
    body: JSON.stringify({ mapping: required, options: initialOptions }),
  }));
  expect(commit).toBeDisabled();
  expect(screen.getByText(firstHash)).toBeVisible();

  view.rerender(workflow(required, initialOptions, nextHash));
  expect(commit).toBeEnabled();
  expect(screen.getByText(nextHash)).toBeVisible();
  fireEvent.change(duplicateHandling, { target: { value: "review" } });
  expect(commit).toBeDisabled();
  fireEvent.change(duplicateHandling, { target: { value: "strict" } });
  expect(commit).toBeEnabled();

  view.rerender(workflow(required, { ...initialOptions, dedupeMode: "review" }, "c".repeat(64)));
  expect(commit).toBeDisabled();
  fireEvent.change(duplicateHandling, { target: { value: "review" } });
  expect(commit).toBeEnabled();
});
