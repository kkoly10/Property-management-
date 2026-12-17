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
const eventKey = "a".repeat(64);
const pageKey = "b".repeat(64);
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
    mode: "ready", unitId, total: 1, nextKey: null,
    nextAction: { kind: "tour", label: "Review tour request", reference: "TOUR-38D398F569A0", targetId: null },
    events: [{
      eventKey, label: "All parties signed", kind: "agreement", targetId: agreementId,
      reference: "APP-A712C3DE9901", occurredAt: eventDate,
    }],
  });
  const { container } = render(await RentalPage(route));
  expect(services.activity).toHaveBeenCalledWith(organizationId, unitId, {});
  const panel = screen.getByRole("region", { name: "Rental activity" });
  expect(within(panel).getByRole("link", { name: "Review tour request" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}/tours?ref=TOUR-38D398F569A0`);
  expect(within(panel).getByRole("link", { name: "All parties signed" }))
    .toHaveAttribute("href", `/app/agreements/${agreementId}`);
  expect(within(panel).getByRole("link", { name: "View activity entry, All parties signed" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}?activityEvent=${eventKey}#rental-activity`);
  expect(within(panel).getByText("1 activity entry")).toBeVisible();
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

it("renders Spanish activity and access labels with the property's time zone and original scoped records", async () => {
  services.workspace.mockResolvedValue({
    mode: "ready", organization: { organizationId }, tenancies: [],
    units: [{ id: unitId, property_id: propertyId, unit_code: "Garden suite",
      rental_details: { entrance: "private", kitchen: "shared", bathroom: "none", utilitiesNotes: "Hot water included." } }],
    properties: [{ id: propertyId, address_line1: "Fixture street", locality: "Fixture city",
      time_zone: "America/Toronto", country_code: "CA" }],
  });
  services.activity.mockResolvedValue({
    mode: "ready", unitId, total: 2, nextKey: null,
    nextAction: { kind: "tour", label: "Review tour request", reference: "TOUR-38D398F569A0", targetId: null },
    events: [
      { eventKey, label: "All parties signed", kind: "agreement", targetId: agreementId, reference: "APP-A712C3DE9901", occurredAt: eventDate },
      { eventKey: pageKey, label: "Future event label", kind: "agreement", targetId: agreementId, reference: null, occurredAt: eventDate },
    ],
  });
  const { container } = render(await RentalPage(spanishRoute));
  expect(services.activity).toHaveBeenCalledWith(organizationId, unitId, { lang: "es-MX" });
  const panel = within(screen.getByRole("region", { name: "Actividad de la renta" }));
  expect(panel.getByText("Siguiente paso")).toBeVisible();
  expect(panel.getByRole("link", { name: "Revisa la solicitud de visita" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}/tours?ref=TOUR-38D398F569A0`);
  expect(panel.getByRole("link", { name: "Todas las partes firmaron" })).toHaveAttribute("href", `/app/agreements/${agreementId}`);
  expect(within(panel.getByRole("link", { name: "Future event label" }))
    .getByText("Future event label", { exact: true })).toHaveAttribute("lang", "en-US");
  expect(panel.getByText("APP-A712C3DE9901")).toBeVisible();
  const date = container.querySelector("time");
  expect(date).toHaveAttribute("datetime", eventDate);
  const formatter = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Toronto" });
  expect(date).toHaveTextContent(formatter.format(new Date(eventDate)), { normalizeWhitespace: true });
  expect(screen.getByRole("heading", { name: "Espacios privados y compartidos" })).toBeVisible();
  for (const label of ["Privado", "Compartido", "Sin acceso", "Sin registrar"]) {
    expect(screen.getByText(label, { exact: true })).toBeVisible();
  }
  expect(screen.getByText("Hot water included.", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Detalles de la propiedad (en inglés)" })).toHaveAttribute("href", `/app/properties/${propertyId}`);
});

it("pages and reopens exact Spanish activity without falling through to the newest entries", async () => {
  const event = { eventKey, label: "Tour rescheduled", kind: "tour", targetId: null,
    reference: "TOUR-38D398F569A0", occurredAt: eventDate };
  services.activity.mockResolvedValueOnce({ mode: "ready", unitId, total: 31, nextKey: pageKey, nextAction: null, events: [event] })
    .mockResolvedValueOnce({ mode: "event", event })
    .mockResolvedValueOnce({ mode: "invalidCursor" })
    .mockResolvedValueOnce({ mode: "missingEvent" });
  const history = { ...route, searchParams: Promise.resolve({ lang: "es-MX", activityAfter: eventKey }) };
  const exact = { ...route, searchParams: Promise.resolve({ lang: "es-MX", activityEvent: eventKey }) };
  const restart = `/app/rentals/${unitId}?lang=es-MX#rental-activity`;
  const { rerender } = render(await RentalPage(history));
  const panel = () => within(screen.getByRole("region", { name: "Actividad de la renta" }));
  expect(panel().getByText("31 registros de actividad")).toBeVisible();
  expect(panel().getByRole("link", { name: "Actividad anterior" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}?activityAfter=${pageKey}&lang=es-MX#rental-activity`);
  expect(panel().getByRole("link", { name: "Ver detalle de la actividad, Visita reprogramada" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}?activityEvent=${eventKey}&lang=es-MX#rental-activity`);
  expect(panel().getByRole("link", { name: "Volver a la actividad más reciente" })).toHaveAttribute("href", restart);

  rerender(await RentalPage(exact));
  expect(panel().getByRole("link", { name: "Visita reprogramada" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}/tours?ref=TOUR-38D398F569A0`);
  expect(panel().queryByText("Siguiente paso")).toBeNull();
  expect(panel().queryByRole("link", { name: "Actividad anterior" })).toBeNull();

  rerender(await RentalPage(history));
  expect(panel().getByRole("alert")).toHaveTextContent("Esta página de actividad ya no está disponible.");
  expect(panel().getByRole("link", { name: "Volver a la actividad más reciente" })).toHaveAttribute("href", restart);
  expect(panel().queryByRole("list")).toBeNull();
  rerender(await RentalPage(exact));
  expect(panel().getByRole("alert")).toHaveTextContent("Este registro de actividad no está disponible.");
  expect(panel().queryByRole("list")).toBeNull();
});

it("reopens scoped professional activity without offering listing management to a restricted operator", async () => {
  const workspace = {
    mode: "ready", organization: { organizationId, customerPath: "property_manager" },
    units: [{ id: unitId, property_id: propertyId, unit_code: "Garden suite" }],
    properties: [{ id: propertyId, address_line1: "Fixture street", locality: "Fixture city",
      time_zone: "America/Toronto", country_code: "CA" }],
  };
  services.workspace.mockResolvedValueOnce({ ...workspace, canManageListing: false }).mockResolvedValueOnce({ ...workspace, canManageListing: true });
  services.activity.mockResolvedValueOnce({ mode: "event", event: {
    eventKey, label: "Tour rescheduled", kind: "tour", targetId: null,
    reference: "TOUR-38D398F569A0", occurredAt: eventDate,
  } }).mockResolvedValueOnce({ mode: "unavailable" });
  const exactQuery = { lang: "es-MX", activityEvent: eventKey };
  const { rerender } = render(await RentalPage({ ...spanishRoute, searchParams: Promise.resolve(exactQuery) }));
  expect(screen.getByRole("heading", { name: "Arrendamiento · Garden suite" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver a las unidades de la propiedad (en inglés)" }))
    .toHaveAttribute("href", `/app/properties/${propertyId}#units`);
  expect(screen.queryByRole("link", { name: "Administra el anuncio" })).toBeNull();
  expect(services.activity).toHaveBeenCalledWith(organizationId, unitId, exactQuery);
  const panel = within(screen.getByRole("region", { name: "Actividad de la renta" }));
  expect(panel.getByRole("link", { name: "Visita reprogramada" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}/tours?ref=TOUR-38D398F569A0`);
  expect(panel.getByRole("link", { name: "Volver a la actividad más reciente" }))
    .toHaveAttribute("href", `/app/rentals/${unitId}?lang=es-MX#rental-activity`);
  expect(services.firstAction).not.toHaveBeenCalled();
  rerender(await RentalPage(spanishRoute));
  expect(screen.getByRole("link", { name: "Administra el anuncio" })).toHaveAttribute("href", `/app/rentals/${unitId}/listing?lang=es-MX`);
  expect(screen.queryByRole("region", { name: "Actividad de la renta" })).toBeNull();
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

it.each([
  { label: "explicit deferral", mode: { mode: "ready", action: "later" }, heading: "Renta preparada para después" },
  { label: "an established rental without a choice", mode: { mode: "none" }, heading: "¿Ya tienes un contrato firmado?" },
  { label: "a failed choice query", mode: { mode: "unavailable" }, heading: "El siguiente paso de la renta no está disponible" },
])("renders $label independently from the rental record", async ({ mode, heading }) => {
  landlordWorkspace();
  services.firstAction.mockResolvedValue(mode);
  services.payment.mockResolvedValue({ mode: "ready", items: [] });
  services.notification.mockResolvedValue({ mode: "ready", profile: { version: 1 } });
  render(await RentalPage(spanishRoute));

  expect(screen.getByRole("heading", { name: heading })).toBeVisible();
  const existing = screen.getByRole("link", { name: "Agrega al inquilino que ya tienes" });
  const listing = screen.getByRole("link", { name: "Prepara un anuncio para compartir" });
  expect(existing).toHaveAttribute("href", `/app/rentals/${unitId}/setup?lang=es-MX`);
  expect(listing).toHaveAttribute("href", `/app/rentals/${unitId}/listing?lang=es-MX`);
  expect(existing.classList.contains("bg-primary")).toBe(mode.mode === "none");
  expect(listing).not.toHaveClass("bg-primary");
  if (mode.mode === "unavailable") {
    const recovery = within(screen.getByRole("alert")).getByRole("link", { name: "Vuelve a cargar el siguiente paso" });
    expect(recovery).toHaveAttribute("href", `/app/rentals/${unitId}?lang=es-MX`);
  } else {
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  }
});

it("prioritizes the live rental relationship over an earlier deferral", async () => {
  landlordWorkspace([tenancy]);
  services.firstAction.mockResolvedValue({ mode: "ready", action: "later" });
  services.payment.mockResolvedValue({ mode: "ready", items: [] });
  services.notification.mockResolvedValue({ mode: "ready", profile: { version: 1 } });
  services.inspections.mockResolvedValue({ data: { canManage: true, items: [], nextCursor: null } });
  render(await RentalPage(route));

  expect(screen.getByRole("heading", { name: "Manage your rental" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Rental prepared for later" })).not.toBeInTheDocument();
});

it("shows the actual first-rental prerequisites independently of the primary first action", async () => {
  landlordWorkspace();
  services.firstAction.mockResolvedValue({ mode: "ready", action: "find_renter" });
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
