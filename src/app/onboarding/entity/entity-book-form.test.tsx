import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EntityBookForm } from "./entity-book-form";

vi.mock("./actions", () => ({ createEntityBookAction: vi.fn() }));
afterEach(cleanup);

const idempotencyKey = "30000000-0000-4000-8000-000000000003";

it("keeps the Canadian operating default and read-only currency in Mexican Spanish", () => {
  render(<EntityBookForm country="CA" presentationLocale="es-MX" idempotencyKey={idempotencyKey} />);
  const country = screen.getByLabelText("País");
  const currency = screen.getByLabelText("Moneda funcional");
  expect(country).toHaveValue("CA");
  expect(country).toHaveDisplayValue("Canadá");
  expect(currency).toHaveValue("CAD");
  expect(currency).toHaveAttribute("readonly");
  fireEvent.change(country, { target: { value: "MX" } });
  expect(country).toHaveDisplayValue("México");
  expect(currency).toHaveValue("MXN");
});

it("uses English by default and restores the draft country before the workspace suggestion", () => {
  render(<EntityBookForm country="CA" draft={{ revision: 3, fields: { countryCode: "US" } }} idempotencyKey={idempotencyKey} />);
  expect(screen.getByLabelText("Country")).toHaveValue("US");
  expect(screen.getByLabelText("Functional currency")).toHaveValue("USD");
  expect(screen.getByRole("button", { name: "Create entity and book" })).toBeVisible();
});
