import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ResidentPaymentRetryContext, ResidentPaymentSessionOption } from "@/lib/data/finance";
import { ResidentPaymentForm } from "./resident-payment-form";

const option: ResidentPaymentSessionOption = {
  tenancyId: "10000000-0000-4000-8000-000000000001",
  organizationId: "20000000-0000-4000-8000-000000000002",
  organizationName: "Crecy Test",
  propertyName: "Maple Court",
  unitCode: "101",
  currencyCode: "USD",
  connectionStatus: "enabled",
  availableMethods: ["card", "bank"],
  charges: [{ chargeId: "30000000-0000-4000-8000-000000000003", description: "Monthly rent", dueDate: "2026-08-01", amountMinor: 100000, remainingMinor: 30000 }],
};

const retry: ResidentPaymentRetryContext = {
  paymentId: "40000000-0000-4000-8000-000000000004",
  publicReference: "PAY-FAILED0001",
  tenancyId: option.tenancyId,
  amountMinor: 50000,
  currencyCode: "USD",
  method: "bank",
  failureCode: "checkout_session_expired",
  failedAt: "2026-07-22T12:00:00Z",
  allocations: [{ chargeId: option.charges[0].chargeId, amountMinor: 50000 }],
};

afterEach(cleanup);

describe("ResidentPaymentForm retry", () => {
  it("prefills a new attempt without exceeding the charge amount still available", () => {
    render(<ResidentPaymentForm options={[option]} retry={retry} disabled={false} />);

    expect(screen.getByLabelText("Payment amount (USD)")).toHaveValue("300.00");
    // Each allocation input now carries its own accessible name ("Apply to Monthly rent") instead of
    // every one of them being labelled "Apply" -- the visible "Apply" is a column heading now.
    expect(screen.getByLabelText("Apply to Monthly rent")).toHaveValue("300.00");
    expect(screen.getByRole("radio", { name: /bank account/i })).toBeChecked();
    expect(screen.getByText("$300.00 / $300.00")).toBeInTheDocument();
  });

  it("localizes a former home's unavailable CAD payment and keeps the English authorization exact", () => {
    render(<ResidentPaymentForm options={[{ ...option, tenancyStatus: "closed", currencyCode: "CAD", availableMethods: [] }]}
      retry={{ ...retry, currencyCode: "CAD" }} disabled={false} locale="es-MX" />);
    expect(screen.getByRole("combobox", { name: "Vivienda" })).toHaveValue(option.tenancyId);
    expect(screen.getByRole("option", { name: "Maple Court · Unidad 101 · Arrendamiento anterior" })).toBeInTheDocument();
    expect(screen.getByLabelText("Importe del pago (CAD)")).toHaveValue("300.00");
    expect(screen.getByLabelText("Aplicar a Monthly rent")).toHaveValue("300.00");
    expect(screen.getByText("Los pagos en línea no están disponibles")).toBeVisible();
    expect(screen.getByRole("button", { name: "Revisar pago" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "I authorize this payment to the property’s connected Stripe account. I understand the payment remains pending until Stripe confirms it and that bank payments may take several business days." }))
      .not.toBeChecked();
    expect(screen.getByText(/I authorize this payment/)).toHaveAttribute("lang", "en-US");
    expect(screen.getByText("La autorización de pago está en inglés.")).toBeVisible();
  });
});
