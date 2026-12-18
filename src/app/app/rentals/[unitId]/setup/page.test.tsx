import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { activationFixture, agreementDoc, agreementVersion, leaseActor, leaseFixture, leaseOrg, leaseUnit } from "@/lib/validation/homeowner-lease.fixture";

const services = vi.hoisted(() => ({
  workspace: vi.fn(), rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), in: vi.fn(), maybeSingle: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`redirect:${path}`); }),
}));
vi.mock("@/lib/data/homeowner-rentals", () => ({ getRentalWorkspace: services.workspace }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: services.rpc, from: services.from }) }));
vi.mock("@/lib/data/leasing", () => ({ getResidentDirectory: vi.fn() }));
const signedRenters = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/rental-agreements", () => ({ getSignedAgreementRenters: signedRenters }));
vi.mock("next/navigation", async (load) => ({
  ...await load<typeof import("next/navigation")>(),
  useRouter: () => ({ replace: vi.fn() }),
  redirect: services.redirect,
}));

import HomeownerLeaseSetupPage from "./page";

const initial = { ...leaseFixture(), currency: "CAD" };
const workspace = {
  mode: "ready",
  actorId: leaseActor,
  organization: { organizationId: leaseOrg, customerPath: "self_managing" },
  units: [{ id: leaseUnit, unit_code: "Exact rental" }],
};
const params = Promise.resolve({ unitId: leaseUnit });
const setupSearch = Promise.resolve({ lang: "es-MX", setupId: initial.setupId! });
const originalResult = activationFixture();
const newerVersion = "50000000-0000-4000-8000-000000000007";
const exactFile = {
  id: agreementVersion, document_id: agreementDoc, organization_id: leaseOrg,
  upload_status: "clean", mime_type: "application/pdf", storage_bucket: "private-documents",
  documents: { organization_id: leaseOrg, property_id: initial.propertyId, tenancy_id: originalResult.tenancyId,
    unit_id: leaseUnit, document_type: "signed_lease" },
};

beforeEach(() => {
  vi.resetAllMocks();
  services.workspace.mockResolvedValue(workspace);
  services.rpc.mockResolvedValue({ data: initial, error: null });
  const query = { select: services.select, eq: services.eq, in: services.in, maybeSingle: services.maybeSingle };
  services.from.mockReturnValue(query);
  services.select.mockReturnValue(query);
  services.eq.mockReturnValue(query);
  services.in.mockReturnValue(query);
  services.maybeSingle.mockResolvedValue({ data: null, error: null });
});
afterEach(cleanup);

it("shows the Spanish existing-renter form and a same-rental return without changing scoped data", async () => {
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang: "es-MX", setupId: initial.setupId! }) }));
  const heading = screen.getByRole("heading", { name: "Registra una renta con contrato firmado" });
  expect(heading.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText(/Exact rental · CAD/)).toBeVisible();
  expect(screen.getByLabelText("Nombre — inquilino 1")).toHaveValue("Jamie");
  expect(screen.getByRole("button", { name: "Guarda el borrador" })).toBeEnabled();
  expect(screen.getByRole("link", { name: "Volver a mi renta" })).toHaveAttribute("href", `/app/rentals/${leaseUnit}?lang=es-MX`);
  expect(services.rpc).toHaveBeenCalledExactlyOnceWith("get_homeowner_lease_episode", {
    p_organization_id: leaseOrg, p_unit_id: leaseUnit, p_setup_id: initial.setupId,
    p_application_id: null, p_new: false,
  });
});

it("requires a verified operator to edit the Spanish draft", async () => {
  services.workspace.mockResolvedValue({ ...workspace, actorId: null });
  render(await HomeownerLeaseSetupPage({ params, searchParams: setupSearch }));
  expect(screen.getByRole("alert")).toHaveTextContent("Inicia sesión con la cuenta original");
  expect(screen.getByRole("button", { name: "Guarda el borrador" })).toBeDisabled();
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
  expect(services.from).not.toHaveBeenCalled();
});

it.each(["active", "scheduled", "closed"] as const)("links only eligible Spanish receipts to the exact move-in when %s", async (possessionStatus) => {
  const result = { ...activationFixture(), possessionStatus };
  services.rpc.mockResolvedValue({ data: { ...initial, status: "activated", result, possessionStatus }, error: null });
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ lang: "es-MX", setupId: initial.setupId! }) }));
  const handover = screen.queryByRole("link", { name: "Revisa la entrega de llaves" });
  if (possessionStatus === "closed") expect(handover).toBeNull();
  else expect(handover).toHaveAttribute("href", `/app/tenancies/${result.tenancyId}/move-in?lang=es-MX#physical-handover`);
});

it.each(["scheduled", "closed"] as const)("recovers the original PDF from the %s receipt, independent of the latest picker version", async (possessionStatus) => {
  services.rpc.mockResolvedValue({ data: { ...initial, status: "activated", result: originalResult, possessionStatus,
    documents: [{ ...initial.documents[0], versionId: newerVersion }] }, error: null });
  services.maybeSingle.mockResolvedValue({ data: exactFile, error: null });
  render(await HomeownerLeaseSetupPage({ params, searchParams: setupSearch }));
  expect(screen.getByRole("link", { name: "Descarga el PDF original del contrato firmado" }))
    .toHaveAttribute("href", `/api/v1/documents/${agreementDoc}/download?versionId=${agreementVersion}`);
  expect(services.from).toHaveBeenCalledExactlyOnceWith("document_versions");
  expect(services.eq.mock.calls).toEqual([
    ["id", agreementVersion], ["organization_id", leaseOrg], ["upload_status", "clean"],
    ["mime_type", "application/pdf"], ["storage_bucket", "private-documents"],
    ["documents.organization_id", leaseOrg], ["documents.property_id", initial.propertyId],
    ["documents.tenancy_id", originalResult.tenancyId],
  ]);
  expect(services.in).toHaveBeenCalledExactlyOnceWith("documents.document_type", ["lease", "signed_lease"]);
  expect(services.maybeSingle).toHaveBeenCalledOnce();
});

it.each([
  { patch: { id: newerVersion }, name: "a newer version" },
  { patch: { upload_status: "quarantined" }, name: "a quarantined version" },
  { patch: { storage_bucket: "public-documents" }, name: "a different bucket" },
  { patch: { mime_type: "image/png" }, name: "a non-PDF" },
  { patch: { documents: { ...exactFile.documents, organization_id: newerVersion } }, name: "a different organization" },
  { patch: { documents: { ...exactFile.documents, property_id: newerVersion } }, name: "a different property" },
  { patch: { documents: { ...exactFile.documents, tenancy_id: newerVersion } }, name: "a different tenancy" },
  { patch: { documents: { ...exactFile.documents, unit_id: newerVersion } }, name: "a different unit" },
])("keeps the saved receipt readable while withholding $name", async ({ patch }) => {
  services.rpc.mockResolvedValue({ data: { ...initial, status: "activated", result: originalResult, possessionStatus: "closed" }, error: null });
  services.maybeSingle.mockResolvedValue({ data: { ...exactFile, ...patch }, error: null });
  render(await HomeownerLeaseSetupPage({ params, searchParams: setupSearch }));
  expect(screen.getByRole("heading", { name: "Configuración de una renta anterior" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Descarga el PDF original del contrato firmado" })).toBeNull();
});

it("keeps the receipt readable when its signed file is outside current document access", async () => {
  services.rpc.mockResolvedValue({ data: { ...initial, status: "activated", result: originalResult }, error: null });
  services.maybeSingle.mockResolvedValue({ data: null, error: { code: "42501" } });
  render(await HomeownerLeaseSetupPage({ params, searchParams: setupSearch }));
  expect(screen.getByRole("heading", { name: "Tu renta con contrato firmado está configurada" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Descarga el PDF original del contrato firmado" })).toBeNull();
});

const agreementId = "c0000000-0000-4000-8000-00000000000c";
const signed = { agreementId, propertyId: initial.propertyId, unitId: leaseUnit, sourceVersionId: agreementVersion, status: "executed",
  lessees: [{ name: "Ana María Rivera", email: "ana@example.com" }, { name: "Luis Rivera", email: "luis@example.com" }] };

it("starts a new setup from a lease the renters signed: who signed, responsible for rent, and the signed PDF", async () => {
  services.rpc.mockResolvedValue({ data: { ...initial, setupId: null, revision: 0, draft: null }, error: null });
  signedRenters.mockResolvedValue(signed);
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ agreementId }) }));
  expect(signedRenters).toHaveBeenCalledExactlyOnceWith(leaseOrg, agreementId);
  expect(screen.getByLabelText("Household name")).toHaveValue("Rivera household");
  expect(screen.getByLabelText("First name — renter 1")).toHaveValue("Ana María");
  expect(screen.getByLabelText("Last name — renter 1")).toHaveValue("Rivera");
  expect(screen.getByLabelText("Email — renter 2")).toHaveValue("luis@example.com");
  expect(screen.getAllByRole("checkbox", { name: "Financially responsible" }).map((box) => (box as HTMLInputElement).checked)).toEqual([true, true]);
  expect(screen.getByRole("note")).toHaveTextContent(/exactly the people who signed/);
});

it("offers a saved setup the signed lease instead of overwriting it", async () => {
  signedRenters.mockResolvedValue(signed);
  render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ agreementId }) }));
  expect(screen.getByLabelText("First name — renter 1")).toHaveValue("Jamie");
  screen.getByRole("button", { name: "Use the signed lease" }).click();
  expect(await screen.findByRole("note")).toBeVisible();
  expect(screen.getByLabelText("First name — renter 1")).toHaveValue("Ana María");
});

it("ignores a signed lease for another rental, or one already bound to a tenancy", async () => {
  services.rpc.mockResolvedValue({ data: { ...initial, setupId: null, revision: 0, draft: null }, error: null });
  for (const other of [{ ...signed, unitId: "70000000-0000-4000-8000-0000000000ff" }, { ...signed, sourceVersionId: "50000000-0000-4000-8000-0000000000ff" }, null]) {
    signedRenters.mockResolvedValue(other);
    const view = render(await HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ agreementId }) }));
    expect(screen.getByLabelText("First name — renter 1")).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent(/already part of a tenancy, or it is not filed/);
    view.unmount();
  }
});

it("starts another setup when the rental's last one is finished", async () => {
  services.rpc.mockResolvedValue({ data: { ...initial, status: "activated", result: originalResult }, error: null });
  await expect(HomeownerLeaseSetupPage({ params, searchParams: Promise.resolve({ agreementId }) }))
    .rejects.toThrow(`redirect:/app/rentals/${leaseUnit}/setup?new=1&agreementId=${agreementId}`);
  expect(signedRenters).not.toHaveBeenCalled();
});
