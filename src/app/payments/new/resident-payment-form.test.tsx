import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

describe("ResidentPaymentForm amount", () => {
  const twoCharges: ResidentPaymentSessionOption = { ...option, charges: [
    { chargeId: "30000000-0000-4000-8000-000000000013", description: "December rent", dueDate: "2026-12-01", amountMinor: 135000, remainingMinor: 135000 },
    { chargeId: "30000000-0000-4000-8000-000000000003", description: "November rent", dueDate: "2026-11-01", amountMinor: 135000, remainingMinor: 50000 },
  ] };

  it("fills in the balance and applies a smaller amount to the oldest charge first", () => {
    render(<ResidentPaymentForm options={[twoCharges]} disabled={false} />);

    const amount = screen.getByLabelText("Payment amount (USD)");
    expect(amount).toHaveValue("1850.00");
    expect(screen.getByText("$1,850.00 / $1,850.00")).toBeInTheDocument();
    expect(screen.queryByLabelText("Apply to November rent")).not.toBeInTheDocument();

    fireEvent.change(amount, { target: { value: "600" } });
    expect(screen.getByText("$600.00 / $600.00")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Change how it’s applied" }));
    expect(screen.getByLabelText("Apply to November rent")).toHaveValue("500.00");
    expect(screen.getByLabelText("Apply to December rent")).toHaveValue("100.00");
  });

  it("stops an amount larger than the balance before checkout", () => {
    render(<ResidentPaymentForm options={[twoCharges]} disabled={false} locale="es-MX" />);

    fireEvent.change(screen.getByLabelText("Importe del pago (USD)"), { target: { value: "2000" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar pago" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Es más de lo que debes.");
  });
});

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

describe("ResidentPaymentForm payment rules", () => {
  it("explains paused online payments and keeps checkout closed", () => {
    render(<ResidentPaymentForm options={[{ ...option, onlinePaymentsAllowed: false, partialPaymentsAllowed: true, dueNowMinor: 30000 }]} disabled={false} />);
    expect(screen.getByText("Online payments are paused for this home")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review payment" })).toBeDisabled();
  });

  it("refuses less than everything due today when the home takes full payments only", () => {
    render(<ResidentPaymentForm options={[{ ...option, onlinePaymentsAllowed: true, partialPaymentsAllowed: false, dueNowMinor: 30000 }]} disabled={false} locale="es-MX" />);
    expect(screen.getByText(/necesita todo lo que vence hoy, .*300\.00/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Importe del pago (USD)"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar pago" }));
    expect(screen.getByRole("alert")).toHaveTextContent("en un solo pago");
  });
});
