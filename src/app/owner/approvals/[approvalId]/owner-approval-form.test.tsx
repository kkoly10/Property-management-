import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OwnerApprovalForm } from "./owner-approval-form";

const { refresh, send } = vi.hoisted(() => ({ refresh: vi.fn(), send: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const approvalRequestId = "d0000000-0000-4000-8000-000000000001";
const version = 9;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", send);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the exact rejection body and idempotency key on the existing same-choice transport retry", async () => {
  send.mockRejectedValueOnce(new Error("fetch failed"))
    .mockResolvedValueOnce(Response.json({ decision: "rejected", workOrderStatus: "assigned", workOrderApprovalStatus: "rejected" }));
  render(<OwnerApprovalForm approvalRequestId={approvalRequestId} version={version} disabled={false} locale="es-MX" />);
  const reject = screen.getByRole("button", { name: "Rechazar" });
  expect(reject).toBeDisabled();
  const reason = "El importe no coincide.";
  fireEvent.change(screen.getByRole("textbox", { name: "Comentario" }), { target: { value: `  ${reason}  ` } });
  fireEvent.click(reject);
  expect(await screen.findByRole("alert")).toHaveTextContent("No pudimos confirmar la decisión.");
  expect(refresh).not.toHaveBeenCalled();

  fireEvent.click(reject);
  expect(await screen.findByText("Decisión registrada")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Estado de la solicitud: Rechazada.");
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(send.mock.calls[0]).toEqual([`/api/v1/owner-approvals/${approvalRequestId}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": expect.stringMatching(/^[0-9a-f-]{36}$/) },
    body: JSON.stringify({ decision: "rejected", reason, expectedVersion: version }),
  }]);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("localizes the existing optimistic-concurrency refusal", async () => {
  send.mockResolvedValueOnce(Response.json({
    error: "This request changed since you opened it. Refresh to see the recorded decision.",
  }, { status: 409 }));
  render(<OwnerApprovalForm approvalRequestId={approvalRequestId} version={version} disabled={false} locale="es-MX" />);
  fireEvent.click(screen.getByRole("button", { name: "Aprobar" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("La solicitud cambió desde que la abriste.");
  expect(refresh).not.toHaveBeenCalled();
});

it("keeps both localized decision controls disabled in preview", () => {
  render(<OwnerApprovalForm approvalRequestId={approvalRequestId} version={version} disabled locale="es-MX" />);

  expect(screen.getByRole("textbox", { name: "Comentario" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Aprobar" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Rechazar" })).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
});
