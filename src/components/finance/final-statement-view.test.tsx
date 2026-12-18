import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FinalStatement } from "@/lib/validation/move-out";
import { FinalStatementView } from "./final-statement-view";

afterEach(cleanup);
const statement: FinalStatement = {
  tenancyId: "20000000-0000-4000-8000-000000000001", householdName: "Rivera household", propertyName: "Maple Court",
  propertyAddress: "10 Main Street, Springfield, IL 62701", unitCode: "101", currencyCode: "USD", movedOutOn: "2027-01-31",
  preparedOn: "2027-02-12", forwardingAddress: "12 Harbor Street\nSpringfield, IL 62702", deadline: null,
  deposit: { receivedMinor: 150000, deductions: [{ kind: "other", detail: "Carpet cleaning", amountMinor: 40000, effectiveOn: "2027-02-05" }],
    deductedMinor: 40000, refunds: [{ amountMinor: 110000, effectiveOn: "2027-02-10", reference: "CHECK-1042" }], refundedMinor: 110000, heldMinor: 0 },
  account: { balanceMinor: 2500, openCharges: [{ description: "Water, January", dueDate: "2027-02-01", remainingMinor: 2500 }] },
  statementId: "40000000-0000-4000-8000-000000000001", version: 2, issuedAt: "2027-02-12T15:00:00Z", note: "Refund mailed by check.",
};

describe("final statement", () => {
  it("itemizes the deposit and the balance still owed", () => {
    render(<FinalStatementView statement={statement} issued />);
    expect(screen.getByText("Version 2")).toBeTruthy();
    expect(screen.getByText("Carpet cleaning (Feb 5, 2027)")).toBeTruthy();
    expect(screen.getByText("−$400.00")).toBeTruthy();
    expect(screen.getByText(/Refunded Feb 10, 2027 · ref\. CHECK-1042/)).toBeTruthy();
    expect(screen.getByText("Balance owed")).toBeTruthy();
    expect(screen.getByText("Refund mailed by check.")).toBeTruthy();
  });

  it("marks an unissued preview and speaks Spanish to a Spanish-speaking resident", () => {
    render(<FinalStatementView statement={{ ...statement, account: { balanceMinor: -1500, openCharges: [] } }} issued={false} locale="es-MX" />);
    expect(screen.getByText("Vista previa, no emitida")).toBeTruthy();
    expect(screen.getByText("Saldo a tu favor")).toBeTruthy();
    expect(screen.getByText("Depósito recibido")).toBeTruthy();
  });
});
