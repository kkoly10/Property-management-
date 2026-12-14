import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NotificationPreferencesWorkspace } from "@/lib/data/notification-preferences";
import OperatorNotificationSettingsPage from "./page";

const { preferences } = vi.hoisted(() => ({ preferences: vi.fn() }));
vi.mock("@/lib/data/notification-preferences", () => ({ getNotificationPreferencesWorkspace: preferences }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const channelsOff = { payments: false, maintenance: false, messages: false, documents: false, announcements: false };
const workspace: NotificationPreferencesWorkspace = {
  mode: "ready",
  profile: { locale: "fr-CA", reduceMotion: false, highContrast: false, textScale: "standard", version: 1, hasEmail: true, hasPhone: false },
  channels: { email: channelsOff, sms: channelsOff, whatsapp: channelsOff, push: channelsOff },
  marketing: { email: false, sms: false },
  deliverySummary: { queued: 0, processing: 0, sent: 0, failed: 0, canceled: 0, deadLetter: 0 },
  recentDeliveries: [],
};

afterEach(() => {
  cleanup();
  preferences.mockReset();
});

it("keeps the verified rental return across the Spanish preferences and privacy links", async () => {
  const rental = "/app/rentals/80000000-0000-4000-8000-000000000008?lang=es-MX";
  preferences.mockResolvedValue(workspace);
  render(await OperatorNotificationSettingsPage({ searchParams: Promise.resolve({ returnTo: rental, lang: "es-MX" }) }));

  expect(screen.getByRole("heading", { name: "Cómo recibir avisos de Crecy" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: "Volver" })).toHaveAttribute("href", rental);
  expect(screen.getByLabelText("Idioma y región")).toHaveValue("fr-CA");
  const privacy = new URL(screen.getByRole("link", { name: "Solicitudes de privacidad" }).getAttribute("href")!, "https://crecy.invalid");
  expect(privacy.pathname).toBe("/settings/privacy");
  const returned = new URL(privacy.searchParams.get("returnTo")!, privacy.origin);
  expect(returned.pathname).toBe("/settings/notifications");
  expect(Object.fromEntries(returned.searchParams)).toEqual({ returnTo: rental, lang: "es-MX" });
});

it("keeps existing English entry and does not carry ambiguous settings parameters", async () => {
  preferences.mockResolvedValue(workspace);
  render(await OperatorNotificationSettingsPage({ searchParams: Promise.resolve({ returnTo: ["/app", "/app"], lang: ["en-US", "es-MX"] }) }));
  expect(screen.getByRole("heading", { name: "How Crecy reaches you" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/app");
  expect(screen.getByRole("link", { name: "Privacy requests" })).toHaveAttribute("href", "/settings/privacy?returnTo=/settings/notifications");
});
