import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OwnerApprovalLimitForm, parseLimit } from "./owner-approval-limit-form";

const limit = { organizationId: "10000000-0000-4000-8000-000000000001", thresholdMinor: 50000, currencyCode: "USD" as const, canManage: true, version: 4 };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("reads amounts the way people type them, allows zero and empty, refuses the rest", () => {
  expect(parseLimit("1,250.50")).toEqual({ ok: true, minor: 125050 });
  expect(parseLimit("$0")).toEqual({ ok: true, minor: 0 });
  expect(parseLimit("  ")).toEqual({ ok: true, minor: null });
  expect(parseLimit("-5")).toEqual({ ok: false });
  expect(parseLimit("12.345")).toEqual({ ok: false });
});

it("saves a new limit, keeps the confirmation, and sends the next change against the new version", async () => {
  const bodies: Array<{ thresholdMinor: number | null; expectedVersion: number }> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    return { ok: true, json: async () => ({ thresholdMinor: body.thresholdMinor, version: body.expectedVersion + 1, changed: true }) } as Response;
  }));
  render(<OwnerApprovalLimitForm limit={limit} locale="en-US" disabled={false} />);
  expect(screen.getByRole("button", { name: "Save limit" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Limit (USD)"), { target: { value: "750" } });
  expect(screen.getByText("Repairs over $750.00 go to the owner first.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
  await screen.findByText("Saved.");
  expect(screen.getByRole("button", { name: "Save limit" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Limit (USD)"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
  await waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies).toEqual([
    { organizationId: limit.organizationId, thresholdMinor: 75000, expectedVersion: 4 },
    { organizationId: limit.organizationId, thresholdMinor: null, expectedVersion: 5 },
  ]);
});

it("shows staff without admin rights the limit read-only", () => {
  render(<OwnerApprovalLimitForm limit={{ ...limit, canManage: false }} locale="es-MX" disabled={false} />);
  expect(screen.getByLabelText("Límite (USD)")).toBeDisabled();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("Solo los administradores del espacio de trabajo pueden cambiarlo.")).toBeInTheDocument();
});
