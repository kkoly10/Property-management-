import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NotificationChannelMatrix } from "@/lib/validation/notification-preferences";
import { NotificationPreferencesForm } from "./notification-preferences-form";

// The device switch has its own tests and its own request; here it would only add a fetch to count.
vi.mock("./push-device-switch", () => ({ PushDeviceSwitch: () => null }));
vi.mock("./phone-number-control", () => ({ PhoneNumberControl: () => null }));

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const profile = { locale: "fr-CA", reduceMotion: false, highContrast: false, textScale: "standard", version: 3, hasEmail: true, hasPhone: false } as const;
const off = { payments: false, maintenance: false, messages: false, documents: false, announcements: false };
const channels: NotificationChannelMatrix = { email: { ...off, payments: true }, sms: off, whatsapp: off, push: off };
const summary = { queued: 0, processing: 0, sent: 1, failed: 0, canceled: 0, deadLetter: 0 };

function show() {
  render(<NotificationPreferencesForm audience="owner" profile={profile} initialChannels={channels} deliverySummary={summary}
    recentDeliveries={[{ notificationJobId: "notice-1", templateCode: "resident_receipt", channel: "email", status: "sent", attempts: 1,
      createdAt: "2026-12-01T12:00:00Z", latestDeliveryStatus: "delivered", latestDeliveryAt: "2026-12-01T12:00:00Z" }]}
    disabled={false} presentation="owner" locale="es-MX" />);
}

afterEach(() => {
  cleanup();
  refresh.mockReset();
  vi.unstubAllGlobals();
});

it("localizes owner controls without changing the saved regional locale or the typed preference command", async () => {
  const save = vi.fn().mockResolvedValue(Response.json({ version: 4 }));
  vi.stubGlobal("fetch", save);
  show();

  expect(screen.getByLabelText("Idioma y región")).toHaveValue("fr-CA");
  const table = within(screen.getByRole("table"));
  expect(table.getByRole("checkbox", { name: "Pagos y distribuciones por SMS" })).toBeDisabled();
  const email = table.getByRole("checkbox", { name: "Pagos y distribuciones por correo electrónico" });
  expect(email).toBeChecked();
  fireEvent.click(email);
  fireEvent.click(screen.getByRole("button", { name: "Guardar preferencias" }));

  expect(await screen.findByText("Se guardaron tus preferencias de notificaciones y accesibilidad.")).toBeVisible();
  expect(save).toHaveBeenCalledExactlyOnceWith("/api/v1/notification-preferences", {
    method: "PUT",
    headers: { "Content-Type": "application/json", "Idempotency-Key": expect.any(String) },
    body: JSON.stringify({ locale: "fr-CA", reduceMotion: false, highContrast: false, textScale: "standard",
      channels: { ...channels, email: off }, expectedVersion: 3 }),
  });
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.getByText("resident receipt")).toBeVisible();
  expect(screen.getByText("Entregada", { exact: true })).toBeVisible();
  const privacy = new URL(screen.getByRole("link", { name: "Solicitudes de privacidad" }).getAttribute("href")!, "https://crecy.invalid");
  expect(privacy.searchParams.get("returnTo")).toBe("/owner/preferences?lang=es-MX");
});

it("uses a localized conflict recovery message and keeps the existing baseline version", async () => {
  const save = vi.fn().mockResolvedValue(Response.json({ code: "VERSION_CONFLICT", error: "Internal detail" }, { status: 409 }));
  vi.stubGlobal("fetch", save);
  show();
  fireEvent.click(screen.getByRole("button", { name: "Guardar preferencias" }));

  expect(await screen.findByText("Tus preferencias cambiaron. Actualiza la página e inténtalo de nuevo.")).toBeVisible();
  expect(screen.queryByText("Internal detail")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Guardar preferencias" })).toBeEnabled());
  expect(JSON.parse(save.mock.calls[0][1].body).expectedVersion).toBe(3);
  expect(refresh).not.toHaveBeenCalled();
});

it("leaves delivery diagnostics off the resident surface", () => {
  render(<NotificationPreferencesForm audience="resident" profile={profile} initialChannels={channels} deliverySummary={{ ...summary, failed: 2 }}
    recentDeliveries={[{ notificationJobId: "notice-2", templateCode: "resident_receipt", channel: "email", status: "failed", attempts: 3,
      createdAt: "2026-12-01T12:00:00Z", latestDeliveryStatus: null, latestDeliveryAt: null }]}
    disabled={false} />);

  expect(screen.queryByText("resident receipt")).not.toBeInTheDocument();
  expect(screen.queryByText(/3 attempts/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save preferences" })).toBeVisible();
});
