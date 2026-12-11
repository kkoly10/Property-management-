import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ replace: vi.fn(), fetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }) }));

import { AgreementClaim } from "./agreement-claim";

const token = "b".repeat(64);
const id = "10000000-0000-4000-8000-000000000001";
const claim = "/documents/agreements/claim";

beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("fetch", mocks.fetch); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

it("switches language after scrubbing the invitation without reloading or consuming it", async () => {
  window.history.replaceState(null, "", `${claim}#token=${token}`);
  mocks.fetch.mockResolvedValue({ status: 202, json: async () => ({ emailRequested: true }) });
  render(<AgreementClaim />);
  await screen.findByRole("button", { name: "Continue to agreement" });
  expect(window.location.hash).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Español (México)" }));
  expect(window.location.pathname + window.location.search).toBe(`${claim}?lang=es-MX`);
  expect(mocks.fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Continuar al contrato" }));
  await screen.findByText(/Revisa el correo que usaste en tu solicitud/);
  expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("/api/v1/rental-agreements/claim?surface=participant&lang=es-MX", expect.objectContaining({
    method: "POST", body: JSON.stringify({ token }),
  }));
});

it("opens only the exact claimed agreement and keeps Spanish without copying its proof to the next URL", async () => {
  window.history.replaceState(null, "", `/documents/agreements/${id}/claim?lang=es-MX#sign_in=synthetic.proof`);
  mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ agreementId: id, claimed: true, replayed: false }) });
  render(<AgreementClaim agreementId={id} initialLocale="es-MX" />);
  const button = await screen.findByRole("button", { name: "Continuar al contrato" });
  expect(window.location.hash).toBe("");
  expect(mocks.fetch).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(`/documents/agreements/${id}?lang=es-MX`));
  expect(mocks.fetch.mock.calls[0][1].body).toBe(JSON.stringify({ agreementId: id, signIn: "synthetic.proof" }));
});
