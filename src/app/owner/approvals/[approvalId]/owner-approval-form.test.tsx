import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ownerApprovalExpectedActorHeader, ownerApprovalOperationReceiptHeader, ownerApprovalRejectionHeader,
} from "@/lib/validation/owner-approval-recovery";
import { OwnerApprovalForm } from "./owner-approval-form";

const { refresh, send } = vi.hoisted(() => ({ refresh: vi.fn(), send: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const approvalRequestId = "d0000000-0000-4000-8000-000000000001";
const workOrderId = "d1000000-0000-4000-8000-000000000001";
const actorId = "d2000000-0000-4000-8000-000000000001";
const otherActor = "d2000000-0000-4000-8000-000000000002";
const version = 9;
const props = { approvalRequestId, workOrderId, actorId, version, disabled: false, locale: "es-MX" } as const;
const endpoint = `/api/v1/owner-approvals/${approvalRequestId}/decision`;

function success(init: RequestInit, patch: Record<string, unknown> = {}, echo = true) {
  const operationKey = new Headers(init.headers).get("idempotency-key")!;
  return Response.json({
    approvalRequestId, approvalRequestVersion: version + 1, approvalRequestStatus: "rejected", decision: "rejected",
    workOrderId, workOrderStatus: "assigned", workOrderApprovalStatus: "rejected", workOrderVersion: 3, ...patch,
  }, { headers: echo ? { [ownerApprovalOperationReceiptHeader]: operationKey } : {} });
}

function stale() {
  return Response.json({ error: "This request changed since you opened it. Refresh to see the recorded decision." },
    { status: 409, headers: { [ownerApprovalRejectionHeader]: "true" } });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", send);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["transport", "JSON 502"])("recovers the exact decision after an uncertain %s result", async (failure) => {
  if (failure === "transport") send.mockRejectedValueOnce(new Error("fetch failed"));
  else send.mockResolvedValueOnce(Response.json({ error: "gateway failed" }, { status: 502 }));
  send.mockImplementationOnce((_url, init: RequestInit) => success(init));
  render(<OwnerApprovalForm {...props} />);
  const reject = screen.getByRole("button", { name: "Rechazar" });
  expect(reject).toBeDisabled();
  const reason = "El importe no coincide.";
  const comment = screen.getByRole("textbox", { name: "Comentario" });
  fireEvent.change(comment, { target: { value: `  ${reason}  ` } });
  fireEvent.click(reject);
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sí, rechazar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("No pudimos confirmar la decisión.");
  expect(comment).toHaveAttribute("readonly");
  expect(screen.queryByRole("button", { name: "Aprobar" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Rechazar" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Consultar la solicitud de aprobación" }))
    .toHaveAttribute("href", `/owner/approvals/${approvalRequestId}?lang=es-MX`);
  expect(refresh).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Reintentar la misma decisión" }));
  expect(await screen.findByText("Decisión registrada")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Estado de la solicitud: Rechazada.");
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(send.mock.calls[0]).toEqual([endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": expect.stringMatching(/^[0-9a-f-]{36}$/),
      [ownerApprovalExpectedActorHeader]: actorId },
    body: JSON.stringify({ decision: "rejected", reason, expectedVersion: version }),
  }]);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("asks before sending a decision and lets the owner go back", () => {
  render(<OwnerApprovalForm {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Aprobar" }));

  expect(screen.getByRole("alert")).toHaveTextContent("¿Aprobar este trabajo?");
  expect(screen.getByRole("textbox", { name: "Comentario" })).toHaveAttribute("readonly");
  fireEvent.click(screen.getByRole("button", { name: "Regresar" }));
  expect(screen.getByRole("button", { name: "Aprobar" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Sí, aprobar" })).not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
});

it("localizes the existing optimistic-concurrency refusal", async () => {
  send.mockResolvedValueOnce(stale());
  render(<OwnerApprovalForm {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Aprobar" }));
  fireEvent.click(screen.getByRole("button", { name: "Sí, aprobar" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("La solicitud cambió desde que la abriste.");
  expect(screen.getByRole("button", { name: "Aprobar" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Reintentar la misma decisión" })).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
});

it("keeps both localized decision controls disabled in preview", () => {
  render(<OwnerApprovalForm {...props} disabled actorId={null} />);

  expect(screen.getByRole("textbox", { name: "Comentario" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Aprobar" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Rechazar" })).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  { patch: { approvalRequestId: workOrderId }, echo: true },
  { patch: { approvalRequestVersion: version }, echo: true },
  { patch: { workOrderId: approvalRequestId }, echo: true },
  { patch: { decision: "approved" }, echo: true },
  { patch: {}, echo: false },
])("requires a matching receipt for $patch with operation echo $echo", async ({ patch, echo }) => {
  send.mockImplementationOnce((_url, init: RequestInit) => success(init, patch, echo));
  render(<OwnerApprovalForm {...props} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Comentario" }), { target: { value: "Reason" } });
  fireEvent.click(screen.getByRole("button", { name: "Rechazar" }));
  fireEvent.click(screen.getByRole("button", { name: "Sí, rechazar" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("No pudimos confirmar la decisión.");
  expect(refresh).not.toHaveBeenCalled();
});

it("does not unlock an uncertain decision when the later request is refused or the actor changes", async () => {
  send.mockResolvedValueOnce(Response.json({ error: "gateway failed" }, { status: 502 })).mockResolvedValueOnce(stale());
  const { rerender } = render(<OwnerApprovalForm {...props} />);
  const retry = () => screen.getByRole("button", { name: "Reintentar la misma decisión" });
  fireEvent.click(screen.getByRole("button", { name: "Aprobar" }));
  fireEvent.click(screen.getByRole("button", { name: "Sí, aprobar" }));
  await screen.findByRole("button", { name: "Reintentar la misma decisión" });
  fireEvent.click(retry());
  expect(await screen.findByText("La solicitud cambió desde que la abriste. Actualiza la página para ver la decisión registrada.")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("No pudimos confirmar la decisión.");
  expect(screen.getByRole("textbox", { name: "Comentario" })).toHaveAttribute("readonly");
  expect(retry()).toBeEnabled();
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  rerender(<OwnerApprovalForm {...props} actorId={otherActor} />);
  expect(retry()).toBeDisabled();
  expect(send).toHaveBeenCalledTimes(2);
  expect(refresh).not.toHaveBeenCalled();
});
