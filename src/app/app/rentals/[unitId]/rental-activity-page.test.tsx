import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const services = vi.hoisted(() => ({
  workspace: vi.fn(), activity: vi.fn(), firstAction: vi.fn(), payment: vi.fn(), notification: vi.fn(), inspections: vi.fn(),
}));
vi.mock("@/lib/data/homeowner-rentals", () => ({ getRentalWorkspace: services.workspace }));
vi.mock("@/lib/organization/setup", () => ({ getRentalSetupFirstAction: services.firstAction }));
vi.mock("@/lib/data/payment-connections", () => ({ getPaymentConnectionWorkspace: services.payment }));
vi.mock("@/lib/data/notification-preferences", () => ({ getNotificationPreferencesWorkspace: services.notification }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: services.inspections }) }));
vi.mock("@/lib/data/rental-activity", async (load) => ({
  ...await load<typeof import("@/lib/data/rental-activity")>(),
  getRentalUnitActivity: services.activity,
}));

import RentalPage from "./page";

const unitId = "10000000-0000-4000-8000-000000000001";
const propertyId = "20000000-0000-4000-8000-000000000002";
const organizationId = "30000000-0000-4000-8000-000000000003";
const agreementId = "40000000-0000-4000-8000-000000000004";
const eventId = "50000000-0000-4000-8000-000000000005";
const entityId = "60000000-0000-4000-8000-000000000006";
const bookId = "70000000-0000-4000-8000-000000000007";
const tenancyId = "80000000-0000-4000-8000-000000000008";
const inspectionId = "90000000-0000-4000-8000-000000000009";
const eventDate = "2026-11-23T14:30:00Z";
const route = { params: Promise.resolve({ unitId }), searchParams: Promise.resolve({}) };
const spanishRoute = { ...route, searchParams: Promise.resolve({ lang: "es-MX" }) };
const tenancy = { id: tenancyId, unit_id: unitId, status: "active" };

function landlordWorkspace(tenancies: Array<{ id: string; unit_id: string; status: string }> = []) {
  services.workspace.mockResolvedValue({
    mode: "ready", organization: { organizationId, customerPath: "self_managing", roleCode: "org_owner" },
    units: [{ id: unitId, property_id: propertyId, unit_code: "Test rental" }],
    properties: [{ id: propertyId, address_line1: "Fixture street", locality: "Fixture city", accounting_book_id: bookId,
      time_zone: "America/New_York" }],
    books: [{ id: bookId, operating_entity_id: entityId }], tenancies,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  services.workspace.mockResolvedValue({
    mode: "ready", organization: { organizationId },
    units: [{ id: unitId, property_id: propertyId, unit_code: "Test rental" }],
    properties: [{ id: propertyId, address_line1: "Fixture street", locality: "Fixture city", time_zone: "America/New_York" }],
    tenancies: [],
  });
});
afterEach(cleanup);

it("renders one next action with anchored scoped activity links and an accessible timestamp", async () => {
  services.activity.mockResolvedValue({
    mode: "ready", unitId, nextAction: { kind: "tour", label: "Review tour request", reference: "TOUR-38D398F569A0", targetId: null },
    events: [{
      id: eventId, label: "All parties signed", kind: "agreement", targetId: agreementId,
      reference: "APP-A712C3DE9901", occurredAt: eventDate,
    }],
  });
  const { container } = render(await RentalPage(route));
  expect(services.activity).toHaveBeenCalledWith(organizationId, unitId);
  const panel = screen.getByRole("region", { name: "Rental activity" });
  expect(within(panel).getByRole("link", { name: "Review tour request" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}/tours?ref=TOUR-38D398F569A0`);
  expect(within(panel).getByRole("link", { name: "All parties signed" }))
    .toHaveAttribute("href", `/app/agreements/${agreementId}`);
  expect(within(panel).getByText("APP-A712C3DE9901")).toBeVisible();
  expect(container.querySelector("time")).toHaveAttribute("datetime", eventDate);
});

it("keeps a denied timeline hidden and shows a recoverable error only when its read fails", async () => {
  services.activity.mockResolvedValueOnce({ mode: "unavailable" }).mockResolvedValueOnce({ mode: "error" });
  const { rerender } = render(await RentalPage(route));
  expect(screen.queryByRole("region", { name: "Rental activity" })).toBeNull();
  rerender(await RentalPage(route));
  expect(screen.getByRole("alert")).toHaveTextContent("Activity could not be loaded.");
});

it("returns to the same Spanish existing-renter setup while keeping the rental time zone", async () => {
  services.activity.mockResolvedValue({ mode: "unavailable" });
  render(await RentalPage({ ...route, searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(screen.getByText("Registro privado de la renta · America/New_York")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: "Agrega al inquilino que ya tienes" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}/setup?lang=es-MX`);
  const future = screen.getByRole("link", { name: "Registra un contrato de renta futuro" });
  expect(future).toHaveAttribute("lang", "es-MX");
  expect(future).toHaveAttribute("href", `/app/rentals/${unitId}/setup?new=1&lang=es-MX`);
  expect(screen.queryByRole("region", { name: "Configuración opcional de la renta" })).toBeNull();
  expect(services.payment).not.toHaveBeenCalled();
});

it("shows the actual first-rental prerequisites independently of the primary first action", async () => {
  landlordWorkspace();
  services.firstAction.mockResolvedValue("find_renter");
  services.payment.mockResolvedValue({ mode: "ready", items: [
    { organizationId, operatingEntityId: propertyId, status: "enabled", providerConnectionId: eventId },
    { organizationId, operatingEntityId: entityId, status: "not_connected" },
  ] });
  services.notification.mockResolvedValue({ mode: "ready", profile: { version: 1 } });
  render(await RentalPage(spanishRoute));

  expect(services.payment).toHaveBeenCalledWith(organizationId);
  expect(services.inspections).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Prepara un anuncio para compartir" })).toHaveAttribute("href", `/app/rentals/${unitId}/listing?lang=es-MX`);
  const checklist = within(screen.getByRole("region", { name: "Configuración opcional de la renta" }));
  expect(checklist.getByText("No hay una conexión de pagos registrada para la entidad operativa de esta renta.")).toBeVisible();
  expect(checklist.getByText("Tu cuenta usa las preferencias de notificación predeterminadas.")).toBeVisible();
  expect(checklist.getByText("Registra un contrato para esta renta antes de abrir su inspección de entrada.")).toBeVisible();
  const returnTo = new URLSearchParams({ returnTo: `/app/rentals/${unitId}?lang=es-MX`, lang: "es-MX" });
  expect(checklist.getByRole("link", { name: "Revisa tus preferencias" })).toHaveAttribute("href", `/settings/notifications?${returnTo}`);
  expect(checklist.queryByRole("link", { name: "Revisa el registro de inspecciones" })).toBeNull();
});

it("shows an exact finalized inspection and a recorded payment connection without implying eligibility", async () => {
  landlordWorkspace([tenancy, { ...tenancy, id: eventId, status: "scheduled" }]);
  services.payment.mockResolvedValue({ mode: "ready", items: [{ organizationId, operatingEntityId: entityId,
    status: "enabled", providerConnectionId: eventId, chargesEnabled: false }] });
  services.notification.mockResolvedValue({ mode: "ready", profile: { version: 2 } });
  services.inspections.mockResolvedValue({ data: { canManage: true, items: [
    { id: inspectionId, purpose: "move_in", observedOn: "2026-11-23", finalizedAt: eventDate },
  ], nextCursor: null } });
  render(await RentalPage(route));

  expect(services.inspections).toHaveBeenCalledWith("list_tenancy_condition_inspections", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_before_at: null, p_before_id: null,
  });
  const checklist = within(screen.getByRole("region", { name: "Optional rental setup" }));
  expect(checklist.getByText("Payment connection on record. Review collection eligibility in payment settings.")).toBeVisible();
  expect(checklist.getByText("Your personal notification preferences are saved.")).toBeVisible();
  expect(checklist.getByText("A finalized move-in inspection is on record.")).toBeVisible();
  expect(checklist.getByRole("link", { name: "Review inspection records" })).toHaveAttribute("href", `/app/tenancies/${tenancyId}/inspections?inspection=${inspectionId}`);
});

it.each([
  { title: "an unavailable inspection", result: { error: { code: "P0002" } }, expected: "Move-in inspection status is unavailable." },
  { title: "an inspection which may be on an older page", result: { data: { canManage: true, items: [],
    nextCursor: { createdAt: eventDate, id: inspectionId } } }, expected: "Check the inspection register for an earlier move-in inspection." },
  { title: "a fully read register without a move-in inspection", result: { data: { canManage: true, items: [], nextCursor: null } },
    expected: "No move-in inspection is on record for this tenancy." },
])("distinguishes $title while the other reads are independent", async ({ result, expected }) => {
  landlordWorkspace([tenancy]);
  services.payment.mockResolvedValue({ mode: "ready", items: [{ organizationId: eventId, operatingEntityId: entityId, status: "not_connected" }] });
  services.notification.mockResolvedValue({ mode: "ready", profile: { version: 1 } });
  services.inspections.mockResolvedValue(result);
  render(await RentalPage(route));
  const checklist = within(screen.getByRole("region", { name: "Optional rental setup" }));
  expect(checklist.getByText("Payment connection status is unavailable.")).toBeVisible();
  expect(checklist.queryByRole("link", { name: "Open payment settings" })).toBeNull();
  expect(checklist.getByText("Your account is using the default notification preferences.")).toBeVisible();
  expect(checklist.getByText(expected)).toBeVisible();
});

it("keeps an ambiguous inspection unselected when account preferences are unavailable", async () => {
  landlordWorkspace([{ ...tenancy, status: "scheduled" }, { ...tenancy, id: eventId, status: "scheduled" }]);
  services.payment.mockResolvedValue({ mode: "error", items: [] });
  services.notification.mockResolvedValue({ mode: "error", profile: null });
  render(await RentalPage(spanishRoute));
  const checklist = within(screen.getByRole("region", { name: "Configuración opcional de la renta" }));
  expect(checklist.getByText("Tus preferencias de notificación no están disponibles.")).toBeVisible();
  expect(checklist.getByText("Elige el contrato para el que quieres hacer una inspección.")).toBeVisible();
  expect(checklist.getByRole("link", { name: "Abre el historial de la renta" })).toHaveAttribute("href", `/app/rentals/${unitId}/setup/history?lang=es-MX`);
  expect(services.inspections).not.toHaveBeenCalled();
});
