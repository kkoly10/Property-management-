import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MyConditionInspections from "./page";

const { rpc, getUser, getConfig } = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), getConfig: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc, auth: { getUser } }) }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: getConfig }));
vi.mock("./response-form", () => ({
  InspectionResponseForm: ({ deliveryId }: { deliveryId: string }) => <div data-testid="response-form">{deliveryId}</div>,
}));
vi.mock("@/components/living/living-shell", () => ({ LivingShell: ({ children }: { children: React.ReactNode }) => children }));

const deliveredAt = "2026-12-11T01:50:00Z";
const observedOn = "2026-12-10";
const id = (number: number) => `10000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const deliveryId = id(1);
const actorId = id(31);
const priorNotice = id(40);
const activeNotice = id(41);
const delivery = { deliveryId, deliveredAt, observedOn, purpose: "move_in" };
const originalExplanation = "The exact external notice. Preserve this text.";
const originalItem = "Original latch note.";

beforeEach(() => {
  vi.resetAllMocks();
  getConfig.mockReturnValue({ url: "https://example.invalid" });
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
});
afterEach(cleanup);

it("keeps the selected report, scoped pagination and original correction anchor in Spanish", async () => {
  rpc.mockImplementation(async (procedure) => {
    if (procedure === "list_my_condition_inspections") {
      return { data: Array.from({ length: 26 }, (_, index) => ({ ...delivery, deliveryId: id(index + 1) })) };
    }
    if (procedure === "get_my_condition_inspection") return { data: {
      ...delivery, decision: "acknowledged", comment: "I confirm this was received.", respondedAt: deliveredAt,
      checklist: [{ label: "Latch", condition: "worn", notes: originalItem }], notes: "Original inspection text.",
    } };
    return { data: [
      { id: priorNotice, kind: "deduction", currency: "USD", amountMinor: "2502", effectiveOn: observedOn,
        explanation: originalExplanation, correctedNoticeId: null, hasCorrection: true },
      { id: activeNotice, kind: "correction", currency: "USD", amountMinor: "2502", effectiveOn: observedOn,
        explanation: "Original correction text.", correctedNoticeId: priorNotice, hasCorrection: false },
    ] };
  });
  render(await MyConditionInspections({ searchParams: Promise.resolve({
    inspection: deliveryId, beforeAt: deliveredAt, beforeId: id(29), lang: "es-MX",
  }) }));

  expect(rpc.mock.calls).toEqual([
    ["list_my_condition_inspections", { p_before_at: deliveredAt, p_before_id: id(29) }],
    ["get_my_condition_inspection", { p_delivery_id: deliveryId }],
    ["get_my_inspection_deposit_notices", { p_delivery_id: deliveryId }],
  ]);
  expect(getUser).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: "Inspección de entrada" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Avisos del depósito" })).toBeVisible();
  expect(screen.getByText("Con desgaste")).toBeVisible();
  expect(screen.getByText(originalItem)).toBeVisible();
  expect(screen.getByText(originalExplanation)).toBeVisible();
  expect(screen.getByText(/Deducción externa.*25\.02/)).toBeVisible();
  expect(screen.getByText(/Fecha de observación/).querySelector("time")).toHaveAttribute("datetime", observedOn);
  expect(screen.getByText("Recepción confirmada")).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver el aviso original" })).toHaveAttribute("href", `#deposit-notice-${priorNotice}`);
  expect(screen.getByRole("link", { name: "Volver al inicio" })).toHaveAttribute("href", "/home?lang=es-MX");
  expect(screen.getByRole("link", { name: "Inspecciones más recientes" })).toHaveAttribute("href", "/home/inspections?lang=es-MX");
  const older = screen.getByRole("link", { name: "Inspecciones anteriores" });
  expect(Object.fromEntries(new URL((older as HTMLAnchorElement).href).searchParams)).toEqual({
    beforeAt: deliveredAt, beforeId: id(25), lang: "es-MX",
  });
  expect(screen.getAllByRole("link", { name: /^Entrada ·/ })).toHaveLength(25);
  expect(screen.getAllByRole("link", { name: /^Entrada ·/ })[0]).toHaveAttribute("href", `/home/inspections?inspection=${deliveryId}&lang=es-MX`);
});

it("localizes unavailable exact delivery without rendering notices or allowing a response", async () => {
  rpc.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: null, error: { code: "P0002" } })
    .mockResolvedValueOnce({ data: [{ id: priorNotice, kind: "deduction", amountMinor: "2502", currency: "USD",
      effectiveOn: observedOn, explanation: originalExplanation, correctedNoticeId: null, hasCorrection: false }] });
  render(await MyConditionInspections({ searchParams: Promise.resolve({ inspection: deliveryId, lang: "es-MX" }) }));
  expect(screen.getByRole("alert")).toHaveTextContent("Esta inspección no está disponible.");
  expect(screen.queryByText(originalExplanation)).not.toBeInTheDocument();
  expect(screen.queryByTestId("response-form")).not.toBeInTheDocument();
  expect(getUser).not.toHaveBeenCalled();
});

it("keeps the disconnected preview and home navigation localized without reading data", async () => {
  getConfig.mockReturnValue(null);
  render(await MyConditionInspections({ searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(screen.getByRole("heading", { name: "Inspecciones del estado de la vivienda" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver al inicio" })).toHaveAttribute("href", "/home?lang=es-MX");
  expect(rpc).not.toHaveBeenCalled();
});
