import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proratedMinor, toMinor } from "@/lib/tenancies/charge-money";
import {
  AddChargeForm, AddRecurringChargeForm, EndRecurringChargeButton, LateFeeRuleForm, MoveInProrationForm, PaymentRulesForm, RentChangeForm,
  VoidChargeControl,
} from "./tenancy-money-actions";
import { addRecurringChargeSchema, setLateFeeRuleSchema } from "@/lib/validation/tenancy-charges";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const ORG = "10000000-0000-4000-8000-000000000001";
const TENANCY = "20000000-0000-4000-8000-000000000001";
const CHARGE = "30000000-0000-4000-8000-000000000001";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockReset(); });
const bodyOf = (fetchMock: ReturnType<typeof vi.fn>) => JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));

describe("charge money helpers", () => {
  it("reads typed dollars as cents and refuses anything ambiguous", () => {
    expect(toMinor("1,450.5")).toBe(145050);
    expect(toMinor("$50")).toBe(5000);
    expect(toMinor("0")).toBeNull();
    expect(toMinor("12.345")).toBeNull();
    expect(toMinor("-5")).toBeNull();
  });

  it("prorates by the days in that month, inclusive of both ends", () => {
    expect(proratedMinor(155000, "2027-01-18", "2027-01-31")).toEqual({ days: 14, daysInMonth: 31, amountMinor: 70000 });
    expect(proratedMinor(140000, "2027-02-01", "2027-02-28")).toEqual({ days: 28, daysInMonth: 28, amountMinor: 140000 });
    expect(proratedMinor(140000, "2027-01-30", "2027-02-02")).toBeNull();
    expect(proratedMinor(140000, "2027-01-20", "2027-01-10")).toBeNull();
  });
});

describe("tenancy money forms", () => {
  it("posts a prorated rent charge with the computed amount and a description the resident can read", async () => {
    const fetchMock = vi.fn(async () => Response.json({ chargeId: CHARGE, tenancyId: TENANCY, amountMinor: 70000, status: "open" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AddChargeForm organizationId={ORG} tenancyId={TENANCY} currencyCode="USD" today="2027-01-18" monthlyRentMinor={155000} disabled={false} />);
    fireEvent.change(screen.getByLabelText("Charge for"), { target: { value: "rent" } });
    fireEvent.click(screen.getByLabelText(/Prorate \$1,550.00/));
    fireEvent.change(screen.getByLabelText("Through"), { target: { value: "2027-01-31" } });
    expect(screen.getByText("14 of 31 days = $700.00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add $700.00 charge" }));
    await waitFor(() => expect(screen.getByText(/Added \$700.00/)).toBeTruthy());
    expect(bodyOf(fetchMock)).toEqual({ organizationId: ORG, chargeType: "rent", amountMinor: 70000, dueDate: "2027-01-18",
      description: "Prorated rent, Jan 18, 2027 to Jan 31, 2027 (14 of 31 days)" });
    expect(refresh).toHaveBeenCalled();
  });

  it("reduces a charge only to a lower amount, and says why the server refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "A payment is applied to this charge. Reverse that payment first, or write off what is left." }, { status: 409 })));
    render(<VoidChargeControl organizationId={ORG} chargeId={CHARGE} description="Late fee" amountMinor={5000} currencyCode="USD" />);
    fireEvent.click(screen.getByRole("button", { name: "Void or reduce Late fee" }));
    fireEvent.change(screen.getByLabelText("Why"), { target: { value: "Courtesy" } });
    fireEvent.change(screen.getByLabelText(/Reduce to/), { target: { value: "60" } });
    expect(screen.getByText("Enter an amount below $50.00.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Reduce charge" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Reduce to/), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Reduce charge" }));
    await waitFor(() => expect(screen.getByText(/Reverse that payment first/)).toBeTruthy());
  });

  it("changes rent from a chosen upcoming date", async () => {
    const fetchMock = vi.fn(async () => Response.json({ tenancyId: TENANCY, newAmountMinor: 160000, effectiveOn: "2027-03-01" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<RentChangeForm organizationId={ORG} tenancyId={TENANCY} currencyCode="USD" currentMinor={155000}
      changeDates={["2027-02-01", "2027-03-01", "2027-04-01"]} disabled={false} />);
    expect((screen.getByLabelText("Starting with the rent due") as HTMLSelectElement).value).toBe("2027-03-01");
    fireEvent.change(screen.getByLabelText(/New rent/), { target: { value: "1600" } });
    fireEvent.click(screen.getByRole("button", { name: "Change rent" }));
    await waitFor(() => expect(screen.getByText("Rent becomes $1,600.00 on Mar 1, 2027.")).toBeTruthy());
    expect(bodyOf(fetchMock)).toEqual({ organizationId: ORG, newAmountMinor: 160000, effectiveOn: "2027-03-01" });
  });

  it("saves payment rules only once something changed and a reason is given", async () => {
    const fetchMock = vi.fn(async () => Response.json({ tenancyId: TENANCY, onlinePaymentsAllowed: false, partialPaymentsAllowed: false, changed: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<PaymentRulesForm organizationId={ORG} tenancyId={TENANCY} onlinePaymentsAllowed partialPaymentsAllowed disabled={false} />);
    const save = screen.getByRole("button", { name: "Save payment rules" });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Take online payments/));
    fireEvent.click(screen.getByLabelText(/Take partial payments/));
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Why (kept in the audit trail)"), { target: { value: "  Pay-or-quit notice served " } });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByText(/New payments for this tenancy follow these rules now/)).toBeTruthy());
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/tenancies/${TENANCY}/payment-rules`);
    expect(bodyOf(fetchMock)).toEqual({ organizationId: ORG, onlinePaymentsAllowed: false, partialPaymentsAllowed: false, reason: "Pay-or-quit notice served" });
    expect(refresh).toHaveBeenCalled();
  });
});

describe("monthly charges, late fees and move-in proration", () => {
  const SCHEDULE = "40000000-0000-4000-8000-000000000001";

  it("bills the days before the first scheduled rent in one click", async () => {
    const fetchMock = vi.fn(async () => Response.json({ chargeId: CHARGE, tenancyId: TENANCY, amountMinor: 70000, status: "open" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<MoveInProrationForm organizationId={ORG} tenancyId={TENANCY} currencyCode="USD" from="2027-01-18" through="2027-01-31"
      monthlyRentMinor={155000} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Bill $700.00" }));
    await waitFor(() => expect(screen.getByText("Billed $700.00 for the first 14 days.")).toBeTruthy());
    expect(bodyOf(fetchMock)).toEqual({ organizationId: ORG, chargeType: "rent", amountMinor: 70000, dueDate: "2027-01-18",
      description: "Prorated rent, Jan 18, 2027 to Jan 31, 2027 (14 of 31 days)" });
    expect((screen.getByRole("button", { name: "Bill $700.00" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("adds a monthly parking charge with an optional end", async () => {
    const fetchMock = vi.fn(async () => Response.json({ scheduleId: SCHEDULE, tenancyId: TENANCY, description: "Parking space 12",
      amountMinor: 7500, firstDueDate: "2027-02-01", status: "active" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AddRecurringChargeForm organizationId={ORG} tenancyId={TENANCY} currencyCode="USD" defaultFirstDue="2027-02-01" disabled={false} />);
    fireEvent.change(screen.getByLabelText("Monthly (USD)"), { target: { value: "75" } });
    fireEvent.change(screen.getByLabelText("Description (optional)"), { target: { value: "Parking space 12" } });
    fireEvent.click(screen.getByRole("button", { name: "Add $75.00 a month" }));
    await waitFor(() => expect(screen.getByText("Parking space 12: $75.00 a month from Feb 1, 2027.")).toBeTruthy());
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/tenancies/${TENANCY}/recurring-charges`);
    expect(bodyOf(fetchMock)).toEqual({ organizationId: ORG, chargeType: "parking", description: "Parking space 12", amountMinor: 7500,
      firstDueDate: "2027-02-01", endsOn: null });
  });

  it("asks before ending a monthly charge", async () => {
    const fetchMock = vi.fn(async () => Response.json({ scheduleId: SCHEDULE, status: "ended" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<EndRecurringChargeButton organizationId={ORG} scheduleId={SCHEDULE} description="Parking space 12" />);
    fireEvent.click(screen.getByRole("button", { name: "End Parking space 12" }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "End charge" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/charge-schedules/${SCHEDULE}/end`);
  });

  it("saves a late fee only after staff confirm it follows the lease and local law", async () => {
    const fetchMock = vi.fn(async () => Response.json({ tenancyId: TENANCY, kind: "flat", effectiveOn: "2027-01-05", changed: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<LateFeeRuleForm organizationId={ORG} tenancyId={TENANCY} currencyCode="USD" current={null} disabled={false} />);
    fireEvent.click(screen.getByLabelText(/Charge a late fee automatically/));
    fireEvent.change(screen.getByLabelText("Amount (USD)"), { target: { value: "50" } });
    expect(screen.getByText("Rent due on the 1st gets the fee on the 7th if any of it is still unpaid.")).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save late fee" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/The lease allows this fee/));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByText("Saved. Applies to rent due from Jan 5, 2027.")).toBeTruthy());
    expect(bodyOf(fetchMock)).toEqual({ organizationId: ORG, kind: "flat", amountMinor: 5000, percentBps: null, graceDays: 5, acknowledged: true });
  });

  it("turns late fees off without an amount", async () => {
    const fetchMock = vi.fn(async () => Response.json({ tenancyId: TENANCY, kind: null, effectiveOn: null, changed: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<LateFeeRuleForm organizationId={ORG} tenancyId={TENANCY} currencyCode="USD" disabled={false}
      current={{ kind: "percent", amountMinor: null, percentBps: 500, graceDays: 3 }} />);
    expect((screen.getByLabelText("Percent") as HTMLInputElement).value).toBe("5");
    fireEvent.click(screen.getByLabelText(/Charge a late fee automatically/));
    fireEvent.click(screen.getByRole("button", { name: "Save late fee" }));
    await waitFor(() => expect(screen.getByText("Late fees are off.")).toBeTruthy());
    expect(bodyOf(fetchMock)).toEqual({ organizationId: ORG, kind: null, amountMinor: null, percentBps: null, graceDays: null, acknowledged: false });
  });

  it("validates the request bodies the routes accept", () => {
    expect(setLateFeeRuleSchema.safeParse({ organizationId: ORG, kind: "flat", amountMinor: 5000, percentBps: null, graceDays: 5, acknowledged: false }).success).toBe(false);
    expect(setLateFeeRuleSchema.safeParse({ organizationId: ORG, kind: "percent", amountMinor: null, percentBps: 2500, graceDays: 5, acknowledged: true }).success).toBe(false);
    expect(setLateFeeRuleSchema.safeParse({ organizationId: ORG, kind: null, amountMinor: null, percentBps: null, graceDays: null, acknowledged: false }).success).toBe(true);
    expect(addRecurringChargeSchema.parse({ organizationId: ORG, chargeType: "pet_fee", description: "", amountMinor: 2500,
      firstDueDate: "2027-02-01", endsOn: null }).description).toBeNull();
    expect(addRecurringChargeSchema.safeParse({ organizationId: ORG, chargeType: "rent", description: "", amountMinor: 2500,
      firstDueDate: "2027-02-01", endsOn: null }).success).toBe(false);
    expect(addRecurringChargeSchema.safeParse({ organizationId: ORG, chargeType: "parking", description: "", amountMinor: 2500,
      firstDueDate: "2027-02-01", endsOn: "2027-01-01" }).success).toBe(false);
  });
});
