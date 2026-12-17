import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InspectionResponseForm } from "./response-form";

const { respond, refresh } = vi.hoisted(() => ({ respond: vi.fn(), refresh: vi.fn() }));
vi.mock("./actions", () => ({ respondToInspection: respond }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const actorId = "10000000-0000-4000-8000-000000000001";
const deliveryId = "20000000-0000-4000-8000-000000000002";
const operationId = "30000000-0000-4000-8000-000000000003";
const href = `/home/inspections?inspection=${deliveryId}&lang=es-MX`;
const receipt = { deliveryId, decision: "disagreed", comment: "Latch was loose.", respondedAt: "2026-12-13T12:03:57+00:00" };

function show(locale: "en-US" | "es-MX" = "es-MX") {
  window.history.replaceState(null, "", locale === "es-MX" ? href : href.split("&lang=", 1)[0]);
  return render(<InspectionResponseForm actorId={actorId} deliveryId={deliveryId} operationId={operationId} locale={locale} />);
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
});

it("holds the first explicit decision and normalized comment across a lost response and a rejected retry", async () => {
  respond.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ status: "blocked", reason: "accountChanged", message: "The signed-in account changed." })
    .mockResolvedValueOnce({ status: "success", receipt });
  show();
  const comment = screen.getByRole("textbox", { name: "Comentario" });
  fireEvent.change(comment, { target: { value: " Latch was loose. " } });
  expect(respond).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Registrar desacuerdo" }));

  const retry = await screen.findByRole("button", { name: "Reintentar la misma respuesta" });
  await waitFor(() => expect(retry).toHaveFocus());
  const readback = screen.getByRole("link", { name: /Consultar la respuesta registrada/ });
  expect(readback).toHaveAttribute("href", href);
  expect(readback).toHaveAttribute("target", "_blank");
  expect(comment).toBeDisabled();
  expect(comment).toHaveValue(" Latch was loose. ");
  expect(screen.getByRole("button", { name: "Confirmar recepción" })).toBeDisabled();
  const submitted: FormData = respond.mock.calls[0][0];
  expect(Object.fromEntries(submitted)).toEqual({ expectedActorId: actorId, deliveryId, operationId,
    decision: "disagreed", comment: "Latch was loose." });

  fireEvent.click(retry);
  expect(await screen.findByText(/Se rechazó el último intento/)).toHaveTextContent("Cambió la cuenta con la que iniciaste sesión.");
  expect(comment).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByText("Respuesta registrada.")).toBeVisible();
  expect(respond.mock.calls[1][0]).toBe(submitted);
  expect(respond.mock.calls[2][0]).toBe(submitted);
  expect(refresh).toHaveBeenCalledOnce();
  expect(window.location.search).toBe(`?inspection=${deliveryId}&lang=es-MX`);
});

it("requires an explicit submitter and keeps ordinary edits available after a definite validation rejection", async () => {
  respond.mockResolvedValue({ status: "error", reason: "invalidResponse", message: "Describe the disagreement." });
  const { container } = show();
  fireEvent.submit(container.querySelector("form")!);
  expect(screen.getByRole("alert")).toHaveTextContent("Elige cómo quieres responder.");
  expect(respond).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Registrar desacuerdo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Elige una respuesta y describe cualquier desacuerdo en un máximo de 1,000 caracteres.");
  expect(screen.getByRole("textbox", { name: "Comentario" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Reintentar la misma respuesta" })).not.toBeInTheDocument();
});

it("offers exact retry rather than confirmation for a mismatched success receipt", async () => {
  respond.mockResolvedValue({ status: "success", receipt: { ...receipt, decision: "acknowledged" } });
  show();
  fireEvent.change(screen.getByRole("textbox", { name: "Comentario" }), { target: { value: receipt.comment } });
  fireEvent.click(screen.getByRole("button", { name: "Registrar desacuerdo" }));
  expect(await screen.findByRole("button", { name: "Reintentar la misma respuesta" })).toBeVisible();
  expect(refresh).not.toHaveBeenCalled();
});

it("keeps English acknowledgment and known refusals at the original exact URL", async () => {
  respond.mockResolvedValue({ status: "blocked", reason: "alreadyAnswered", message: "A response is already recorded. Open the report to see it." });
  show("en-US");
  fireEvent.click(screen.getByRole("button", { name: "Acknowledge receipt" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("A response is already recorded.");
  expect(screen.getByRole("link", { name: /Check recorded response/ })).toHaveAttribute("href", `/home/inspections?inspection=${deliveryId}`);
  expect(Object.fromEntries(respond.mock.calls[0][0])).toEqual({
    expectedActorId: actorId, deliveryId, operationId, decision: "acknowledged", comment: "",
  });
});
