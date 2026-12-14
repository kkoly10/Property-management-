import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { reconciliationResolutionActorHeader } from "@/lib/validation/finance";
import { ResolveExceptionControl } from "./resolve-exception-control";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const id = (n: number) => `99500000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const exceptionId = id(1);
const settlementId = id(2);
const organizationId = id(3);
const actorId = id(4);
const originalEvidence = "Reviewed the authorized settlement details.";
const retry = () => screen.getByRole("button", { name: "Retry the same resolution", exact: true });
const receipt = (patch = {}) => Response.json({
  reconciliationExceptionId: exceptionId, settlementBatchId: settlementId, status: "resolved", resolution: "resolved",
  batchCleared: true, resolvedAt: "2026-12-13T00:00:00+00:00", ...patch,
});
const rejected = () => Response.json({
  code: "RECONCILIATION_RESOLUTION_REJECTED", error: "The signed-in account or workspace changed.",
}, { status: 409 });

function open(canReadHistory = true) {
  render(<ResolveExceptionControl exceptionId={exceptionId} settlementId={settlementId} organizationId={organizationId}
    actorId={actorId} canReadHistory={canReadHistory} status="open" disabled={false} />);
}

function resolve(evidence = originalEvidence) {
  fireEvent.change(screen.getByLabelText("Resolution note"), { target: { value: evidence } });
  fireEvent.click(screen.getByRole("button", { name: "Resolve", exact: true }));
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("retains the exact submitted resolution across a denied retry and a mismatched receipt", async () => {
  const transport = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: "Lost response" }, { status: 502 }))
    .mockResolvedValueOnce(rejected())
    .mockResolvedValueOnce(receipt({ settlementBatchId: id(99) }))
    .mockResolvedValueOnce(receipt());
  vi.stubGlobal("fetch", transport);
  open();
  resolve(`  ${originalEvidence}  `);

  await screen.findByText("Resolution outcome unconfirmed");
  expect(screen.getByLabelText("Resolution note")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Waive", exact: true })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Escalate", exact: true })).toBeDisabled();
  fireEvent.click(retry());
  await screen.findByText("The signed-in account or workspace changed.");
  expect(screen.getByText("Resolution outcome unconfirmed")).toBeVisible();
  expect(screen.queryByText("Resolution rejected")).toBeNull();
  fireEvent.click(retry());
  await waitFor(() => expect(retry()).toBeEnabled());
  expect(screen.getByText("Resolution outcome unconfirmed")).toBeVisible();
  expect(screen.queryByText("Resolved", { exact: true })).toBeNull();
  fireEvent.click(retry());
  await screen.findByText("Resolved", { exact: true });
  expect(screen.getByRole("link", { name: "View settlement resolution history" })).toHaveAttribute(
    "href", `/app/payments/settlements/${settlementId}/history`,
  );

  expect(transport).toHaveBeenCalledTimes(4);
  const [request] = transport.mock.calls;
  for (const replay of transport.mock.calls.slice(1)) expect(replay).toEqual(request);
  expect(request[0]).toBe(`/api/v1/reconciliation-exceptions/${exceptionId}/resolution`);
  expect(request[1].headers[reconciliationResolutionActorHeader]).toBe(actorId);
  expect(request[1].headers["idempotency-key"]).toMatch(/^[\da-f-]{36}$/);
  expect(JSON.parse(request[1].body)).toEqual({ organizationId, resolution: "resolved", evidence: originalEvidence });
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Refresh exception queue" }));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("allows a fresh reviewed disposition after a definitive first rejection", async () => {
  const transport = vi.fn().mockResolvedValueOnce(rejected()).mockResolvedValueOnce(receipt());
  vi.stubGlobal("fetch", transport);
  open();
  resolve();
  await screen.findByText("Resolution rejected");
  expect(screen.getByLabelText("Resolution note")).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry the same resolution" })).toBeNull();

  resolve("Reviewed the corrected settlement details.");
  await screen.findByText("Resolved", { exact: true });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls[1][1].headers["idempotency-key"]).not.toBe(transport.mock.calls[0][1].headers["idempotency-key"]);
});

it("confirms the recovered result without exposing a history link when history is unavailable", async () => {
  const transport = vi.fn().mockRejectedValueOnce(new Error("Connection closed")).mockResolvedValueOnce(receipt());
  vi.stubGlobal("fetch", transport);
  open(false);
  resolve();
  await screen.findByText("Resolution outcome unconfirmed");
  fireEvent.click(retry());
  await screen.findByText("Resolved", { exact: true });
  expect(screen.queryByRole("link", { name: "View settlement resolution history" })).toBeNull();
  expect(screen.getByRole("button", { name: "Refresh exception queue" })).toBeVisible();
});
