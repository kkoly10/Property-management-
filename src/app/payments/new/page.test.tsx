import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import NewResidentPaymentPage from "./page";

const { options, retry } = vi.hoisted(() => ({ options: vi.fn(), retry: vi.fn() }));
vi.mock("@/lib/data/finance", () => ({ getResidentPaymentSessionOptions: options, getResidentPaymentRetryContext: retry }));
vi.mock("@/components/living/living-shell", () => ({ LivingShell: ({ children }: { children: ReactNode }) => <>{children}</> }));

const paymentId = "40000000-0000-4000-8000-000000000004";

beforeEach(() => {
  options.mockReset().mockResolvedValue({ mode: "ready", options: [] });
  retry.mockReset().mockResolvedValue({ mode: "not_found" });
});
afterEach(cleanup);

it("preserves the recognized return marker and exact retry identifier in the language link", async () => {
  render(await NewResidentPaymentPage({ searchParams: Promise.resolve({ payment: "returned", retry: paymentId }) }));
  expect(screen.getByText("Payment submitted for confirmation")).toBeVisible();
  expect(screen.getByRole("link", { name: "Español (México)" })).toHaveAttribute("href", `/payments/new?payment=returned&retry=${paymentId}&lang=es-MX`);
  expect(retry).toHaveBeenCalledExactlyOnceWith(paymentId);
  expect(screen.queryByText("Returned from Checkout")).not.toBeInTheDocument();
});

it("keeps checkout exit separate from confirmation and an unavailable balance separate from an empty one", async () => {
  options.mockResolvedValueOnce({ mode: "error", options: [], requestId: "synthetic-read-id" });
  render(await NewResidentPaymentPage({ searchParams: Promise.resolve({ payment: "canceled", lang: "es-MX" }) }));
  expect(screen.getByRole("heading", { name: "Hacer un pago" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText("Saliste de Stripe Checkout")).toBeVisible();
  expect(screen.getByText("Las opciones de pago no están disponibles")).toBeVisible();
  expect(screen.getByText(/synthetic-read-id/)).toBeVisible();
  expect(screen.queryByText("Regresaste de Stripe")).not.toBeInTheDocument();
  expect(screen.queryByText("No hay cargos que puedas pagar")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Inicio" })).toHaveAttribute("href", "/home?lang=es-MX");
  expect(screen.getByRole("link", { name: "English" })).toHaveAttribute("href", "/payments/new?payment=canceled");
  expect(retry).not.toHaveBeenCalled();
});
