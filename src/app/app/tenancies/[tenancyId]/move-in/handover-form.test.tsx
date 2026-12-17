import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { moveInCopy } from "@/lib/tenancies/move-in-locale";
import { MoveInHandoverForm } from "./handover-form";

const { save, refresh } = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/tenancies/move-in-action", () => ({ confirmMoveInHandoverAction: save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const tenancyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const actorId = "30000000-0000-4000-8000-000000000003";
const operationId = "40000000-0000-4000-8000-000000000004";
const href = `/app/tenancies/${tenancyId}/move-in#physical-handover`;
const receipt = { tenancyId, state: "handed_over", version: 2 };

function beginHandover(locale: AuthEntryLocale = "en-US") {
  const { form: copy, keys } = moveInCopy[locale];
  render(<MoveInHandoverForm organizationId={organizationId} actorId={actorId} operationId={operationId} locale={locale} moveIn={{
    tenancyId, state: "planned", status: "active", canManage: true, startOn: "2026-12-04", localToday: "2026-12-10",
    endOn: null, handedOverOn: null, plannedOn: "2026-12-09", keysTransferred: null, conditionReference: null, events: [], version: 1,
  }} />);
  fireEvent.change(screen.getByLabelText(copy.date), { target: { value: "2026-12-09" } });
  fireEvent.change(screen.getByLabelText(keys), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText(copy.condition), { target: { value: "Operator checklist 42" } });
  fireEvent.click(screen.getByRole("checkbox", { name: copy.confirmDates }));
  fireEvent.click(screen.getByRole("button", { name: copy.title }));
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("replays the same handover after a lost response even if a later attempt is refused", async () => {
  save.mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ status: "error", message: "The workspace changed." })
    .mockResolvedValueOnce({ status: "success", receipt });
  beginHandover();
  const retry = await screen.findByRole("button", { name: "Retry same handover" });
  await waitFor(() => expect(retry).toHaveFocus());
  expect(screen.getByRole("link", { name: "Check handover record" })).toHaveAttribute("href", href);
  expect(screen.getByRole("link", { name: "Check handover record" })).toHaveAttribute("target", "_blank");
  for (const control of [screen.getByLabelText("Actual handover date"), screen.getByLabelText("Keys or access devices transferred"),
    screen.getByLabelText("Condition checklist reference or brief summary"), screen.getByRole("checkbox"),
    screen.getByRole("button", { name: "Confirm keys and condition" })]) expect(control).toBeDisabled();
  const original: FormData = save.mock.calls[0][0];
  expect(Object.fromEntries(original)).toEqual({ organizationId, expectedActorId: actorId, tenancyId, operationId, expectedVersion: "1",
    action: "handover", eventOn: "2026-12-09", keys: "2", condition: "Operator checklist 42", keepDates: "on" });
  fireEvent.click(retry);
  expect(await screen.findByText("The latest retry was rejected. The workspace changed.")).toBeVisible();
  expect(screen.getByLabelText("Actual handover date")).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByRole("link", { name: "Open saved handover" })).toHaveAttribute("href", href);
  expect(save.mock.calls).toHaveLength(3);
  expect(save.mock.calls[1][0]).toBe(original);
  expect(save.mock.calls[2][0]).toBe(original);
  expect(refresh).toHaveBeenCalledOnce();
});

it("holds the attempt when the action returns a receipt for another version", async () => {
  save.mockResolvedValue({ status: "success", receipt: { ...receipt, version: 3 } });
  beginHandover();
  expect(await screen.findByText("The handover could not be confirmed.")).toBeVisible();
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Actual handover date")).toHaveValue("2026-12-09");
  expect(screen.getByRole("button", { name: "Confirm keys and condition" })).toBeDisabled();
});

it("unlocks the form with the entered values after a definite initial rejection", async () => {
  save.mockResolvedValue({ status: "error", message: "Another household still has possession or returned it on this date." });
  beginHandover();
  expect(await screen.findByRole("alert")).toHaveTextContent("Another household still has possession");
  expect(screen.getByLabelText("Condition checklist reference or brief summary")).toHaveValue("Operator checklist 42");
  expect(screen.getByRole("button", { name: "Confirm keys and condition" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry same handover" })).toBeNull();
});

it("keeps the exact attempt and saved receipt links in Spanish during recovery", async () => {
  save.mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ status: "error", message: "Another household still has possession or returned it on this date." })
    .mockResolvedValueOnce({ status: "success", receipt });
  beginHandover("es-MX");
  const retry = await screen.findByRole("button", { name: "Reintenta la misma entrega" });
  await waitFor(() => expect(retry).toHaveFocus());
  const localizedHref = `/app/tenancies/${tenancyId}/move-in?lang=es-MX#physical-handover`;
  expect(screen.getByRole("link", { name: "Consulta el registro de entrega" })).toHaveAttribute("href", localizedHref);
  const original = save.mock.calls[0][0] as FormData;
  expect(Object.fromEntries(original)).toEqual({ organizationId, expectedActorId: actorId, tenancyId, operationId, expectedVersion: "1",
    action: "handover", eventOn: "2026-12-09", keys: "2", condition: "Operator checklist 42", keepDates: "on" });
  fireEvent.click(retry);
  expect(await screen.findByText("Se rechazó el último reintento. Otro hogar aún tiene la posesión de la vivienda o la devolvió en esta fecha.")).toBeVisible();
  expect(screen.getByLabelText("Fecha real de entrega")).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByRole("link", { name: "Abre la entrega guardada" })).toHaveAttribute("href", localizedHref);
  expect(save.mock.calls[1][0]).toBe(original);
  expect(save.mock.calls[2][0]).toBe(original);
  expect(refresh).toHaveBeenCalledOnce();
});
