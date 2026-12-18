import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PaymentConnectionItem } from "@/lib/data/payment-connections";
import { PaymentConnectionPanel } from "./payment-connection-panel";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const item: PaymentConnectionItem = {
  organizationId: "b1000000-0000-4000-8000-000000000001", operatingEntityId: "b1000000-0000-4000-8000-000000000002",
  providerConnectionId: "b1000000-0000-4000-8000-000000000003", providerAccountReference: "acct_••••test",
  entityDisplayName: "Fixture entity", countryCode: "US", status: "pending", updatedAt: null,
  chargesEnabled: false, payoutsEnabled: false, capabilities: {}, requirements: {
    currentlyDue: [], eventuallyDue: [], pastDue: [], pendingVerification: [], disabledReason: null,
  },
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const exactGuidance = {
  organizationId: item.organizationId, operatingEntityId: item.operatingEntityId,
  locale: "es-MX" as const, expectedActorId: "b1000000-0000-4000-8000-000000000099",
};

it("waits for an explicit verified refresh and keeps the normal onboarding action available", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ providerConnectionId: item.providerConnectionId, status: "enabled" })));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(<PaymentConnectionPanel items={[item]} authenticatorLevel="aal1" />);
  expect(screen.getByRole("link", { name: "Verify with MFA" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Refresh Stripe status" })).not.toBeInTheDocument();

  rerender(<PaymentConnectionPanel items={[item]} authenticatorLevel="aal2" />);
  expect(screen.getByRole("button", { name: "Continue verification" })).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Refresh Stripe status" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Stripe status refreshed.");
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1/payment-connections/stripe/refresh", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ organizationId: item.organizationId, operatingEntityId: item.operatingEntityId }),
  });
  expect(refresh).toHaveBeenCalledOnce();
});

it("builds both Stripe callbacks from the verified guided scope when explicitly continuing", async () => {
  const origin = window.location.origin;
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "Stubbed provider response" }), { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  render(<PaymentConnectionPanel items={[item]} authenticatorLevel="aal2" guided={exactGuidance} />);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Continúa la verificación" }));
  expect(await screen.findByText("Stubbed provider response")).toBeVisible();
  const body = JSON.parse(fetch.mock.calls[0][1].body);
  const url = `${origin}/settings/payments?workspace=${item.organizationId}&entity=${item.operatingEntityId}&lang=es-MX`;
  expect(body).toEqual({ organizationId: item.organizationId, operatingEntityId: item.operatingEntityId,
    expectedActorId: exactGuidance.expectedActorId, returnUrl: `${url}&stripe=return`, refreshUrl: `${url}&stripe=refresh` });
});

it("reuses the guided operation key across ambiguous provider and transport responses", async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error("Connection dropped"))
    .mockResolvedValueOnce(new Response("invalid JSON"))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Temporarily unavailable" }), { status: 503 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Request still running", code: "COMMAND_IN_PROGRESS" }), { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  render(<PaymentConnectionPanel items={[item]} authenticatorLevel="aal2" guided={exactGuidance} />);
  for (let attempt = 0; attempt < 4; attempt++) {
    fireEvent.click(await screen.findByRole("button", { name: "Continúa la verificación" }));
    await screen.findByText("Conexión no disponible");
  }
  expect(fetch).toHaveBeenCalledTimes(4);
  const operationKeys = fetch.mock.calls.map(([, init]) => init.headers["idempotency-key"]);
  expect(operationKeys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(new Set(operationKeys).size).toBe(1);
});

it("distinguishes a partially enabled guided connection from complete eligibility", () => {
  render(<PaymentConnectionPanel items={[{ ...item, status: "enabled", chargesEnabled: true, payoutsEnabled: false }]}
    authenticatorLevel="aal2" guided={exactGuidance} />);
  expect(screen.getByText("Revisa el estado de Stripe")).toBeVisible();
  expect(screen.getByText("Sin habilitar")).toBeVisible();
  expect(screen.queryByText(/Stripe puede aceptar cobros/)).not.toBeInTheDocument();
});

it("shows Stripe requirements as plain steps instead of field codes", () => {
  render(<PaymentConnectionPanel authenticatorLevel="aal2" items={[{ ...item, status: "requirements_due", requirements: {
    ...item.requirements,
    pastDue: ["tos_acceptance.date"],
    currentlyDue: ["tos_acceptance.ip", "external_account", "person_1AbC.dob.day", "individual.verification.document", "mystery.field"],
  } }]} />);
  expect(screen.getByText("Still needed in Stripe")).toBeTruthy();
  const steps = screen.getAllByRole("listitem").map((node) => node.textContent);
  expect(steps).toEqual([
    "• Accept Stripe's terms of service",
    "• Add the bank account that receives payouts",
    "• Identity details for the account representative",
    "• Other details Stripe asks for",
  ]);
  expect(screen.queryByText(/tos acceptance|›/)).toBeNull();
});
