import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { getJob, getContext, getCancellation } = vi.hoisted(() => ({ getJob: vi.fn(), getContext: vi.fn(), getCancellation: vi.fn() }));
vi.mock("@/lib/data/imports", () => ({ getImportJobDetail: getJob, getImportCancellation: getCancellation }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: getContext }));
vi.mock("./import-workflow", () => ({ ImportWorkflow: () => null }));
vi.mock("./cancel-import-form", () => ({ CancelImportForm: () => null }));

import ImportDetailPage from "./page";

const source = "10000000-0000-4000-8000-000000000001";
const version = "10000000-0000-4000-8000-000000000002";
const job = { id: "10000000-0000-4000-8000-000000000003", sourceDocumentId: source, importType: "portfolio", status: "mapping", sourceTitle: "Imported file",
  sourceHeaders: [], mapping: {}, summary: {}, rows: [], validationHash: null, errorMessage: null };
const page = { params: Promise.resolve({ importJobId: job.id }), searchParams: Promise.resolve({ lang: "es-MX" }) };

beforeEach(() => {
  getCancellation.mockReset();
  getContext.mockResolvedValue({ active: { organizationId: "organization", roleCode: "property_manager", customerPath: "property_manager" } });
});
afterEach(cleanup);

it("links to the original retained version with no latest-version fallback", async () => {
  getJob.mockResolvedValue({ mode: "ready", job: { ...job, sourceDocumentVersionId: version } });
  render(await ImportDetailPage(page));
  expect(screen.queryByRole("link", { name: "Abre el centro de operaciones" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Descarga la versión original" })).toHaveAttribute("href", `/api/v1/documents/${source}/download?versionId=${version}`);
});

it("shows the unavailable exact source without a link to another version", async () => {
  getJob.mockResolvedValue({ mode: "ready", job: { ...job, sourceDocumentVersionId: null } });
  render(await ImportDetailPage(page));
  expect(screen.getByText("El archivo original de esta importación no está disponible para este espacio de trabajo.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Descarga la versión original" })).not.toBeInTheDocument();
});

it("returns a completed professional portfolio import to the command center in the selected language", async () => {
  getJob.mockResolvedValueOnce({ mode: "ready", job: { ...job, status: "completed", sourceDocumentVersionId: version } });
  render(await ImportDetailPage(page));
  expect(screen.getByRole("link", { name: "Abre el centro de operaciones" })).toHaveAttribute("href", "/app?lang=es-MX");
  expect(screen.getByRole("link", { name: "Descarga la versión original" })).toHaveAttribute("href", `/api/v1/documents/${source}/download?versionId=${version}`);
});

it("leaves the professional handoff out of a different import or workspace path", async () => {
  getJob.mockResolvedValueOnce({ mode: "ready", job: { ...job, importType: "combined", status: "completed" } });
  const screenView = render(await ImportDetailPage(page));
  expect(screen.queryByRole("link", { name: "Abre el centro de operaciones" })).not.toBeInTheDocument();
  screenView.unmount();

  getContext.mockResolvedValueOnce({ active: { organizationId: "organization", roleCode: "org_owner", customerPath: "self_managing" } });
  getJob.mockResolvedValueOnce({ mode: "ready", job: { ...job, status: "completed" } });
  render(await ImportDetailPage(page));
  expect(screen.queryByRole("link", { name: "Abre el centro de operaciones" })).not.toBeInTheDocument();
});

it("links an exact canceled assisted import to its read-only receipt in the selected language", async () => {
  getContext.mockResolvedValueOnce({ active: { organizationId: "organization", roleCode: "org_owner" } });
  getJob.mockResolvedValueOnce({ mode: "ready", job: { ...job, status: "canceled" } });
  getCancellation.mockResolvedValueOnce({ mode: "ready", review: { status: "canceled", assisted: true, revision: null, canceledAt: null } });
  render(await ImportDetailPage(page));
  expect(getCancellation).toHaveBeenCalledExactlyOnceWith("organization", job.id);
  expect(screen.getByRole("link", { name: "Ver el comprobante de la importación en revisión" })).toHaveAttribute(
    "href", `/settings/assisted-implementation?stageReceipt=${job.id}&lang=es-MX`);
  expect(screen.queryByRole("link", { name: "Gestiona la importación en revisión" })).not.toBeInTheDocument();
});

it.each([
  { mode: "mfa" },
  { mode: "ready", review: { status: "canceled", assisted: false, revision: null, canceledAt: null } },
  { mode: "ready", review: { status: "ready", assisted: true, revision: null, canceledAt: null } },
])("withholds the receipt link without confirmed canceled assisted scope ($mode)", async (review) => {
  getContext.mockResolvedValueOnce({ active: { organizationId: "organization", roleCode: "org_owner" } });
  getJob.mockResolvedValueOnce({ mode: "ready", job: { ...job, status: "canceled" } });
  getCancellation.mockResolvedValueOnce(review);
  render(await ImportDetailPage(page));
  expect(screen.queryByRole("link", { name: "Ver el comprobante de la importación en revisión" })).not.toBeInTheDocument();
});
