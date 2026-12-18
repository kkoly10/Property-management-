import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TenancyMoveOut } from "@/lib/validation/move-out";
import { deadlineSummary, MoveOutPanel } from "./move-out-panel";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const ORG = "10000000-0000-4000-8000-000000000001";
const TENANCY = "20000000-0000-4000-8000-000000000001";
const PROPERTY = "30000000-0000-4000-8000-000000000001";
const base: TenancyMoveOut = {
  tenancyId: TENANCY, propertyId: PROPERTY, propertyName: "Maple Court", closeoutState: "returned", returnedOn: "2027-01-31",
  localToday: "2027-02-10", rule: { returnDays: 21, clockStart: "move_out" }, canEditRule: true,
  deadline: { days: 21, clockStart: "move_out", waitingForAddress: false, startsOn: "2027-01-31", dueOn: "2027-02-21" },
  daysLeft: 11, forwardingAddress: null, canRecordAddress: true, canIssue: true, preview: null, statements: [], latestStatement: null,
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockReset(); });

describe("deposit deadline summary", () => {
  it("says what is missing before it can count, then counts down and flags a missed deadline", () => {
    expect(deadlineSummary({ ...base, rule: { returnDays: null, clockStart: "move_out" }, deadline: null, daysLeft: null })).toContain("No deposit deadline is set");
    expect(deadlineSummary({ ...base, closeoutState: "planned", deadline: null, daysLeft: null })).toContain("starts when the move-out is recorded");
    expect(deadlineSummary({ ...base, deadline: { ...base.deadline!, waitingForAddress: true, dueOn: null }, daysLeft: null })).toContain("once the resident gives a forwarding address");
    expect(deadlineSummary(base)).toBe("The deposit refund or itemized statement is due Feb 21, 2027, in 11 days.");
    expect(deadlineSummary({ ...base, daysLeft: 0 })).toContain("due today");
    expect(deadlineSummary({ ...base, daysLeft: -2 })).toContain("2 days ago");
    expect(deadlineSummary({ ...base, statements: [{ statementId: TENANCY, version: 1, issuedAt: "2027-02-12T15:00:00Z" }] })).toContain("was issued");
  });
});

describe("move-out panel", () => {
  it("saves the property's deadline rule", async () => {
    const fetchMock = vi.fn(async () => Response.json({ propertyId: PROPERTY, returnDays: 30, clockStart: "later_of_move_out_and_address", changed: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<MoveOutPanel moveOut={base} organizationId={ORG} />);
    const save = screen.getByRole("button", { name: "Save deadline rule" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Days allowed"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Clock starts"), { target: { value: "later_of_move_out_and_address" } });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByText("Saved: 30 days for every move-out at Maple Court.")).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/properties/${PROPERTY}/deposit-rule`);
    expect(JSON.parse(String(init.body))).toEqual({ organizationId: ORG, returnDays: 30, clockStart: "later_of_move_out_and_address" });
  });

  it("issues the statement with the note and says residents are emailed", async () => {
    const fetchMock = vi.fn(async () => Response.json({ statementId: TENANCY, tenancyId: TENANCY, version: 1, issuedAt: "2027-02-12T15:00:00Z" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<MoveOutPanel moveOut={base} organizationId={ORG} />);
    fireEvent.change(screen.getByLabelText("Note to the resident (optional)"), { target: { value: " Refund mailed. " } });
    fireEvent.click(screen.getByRole("button", { name: "Issue final statement" }));
    await waitFor(() => expect(screen.getByText(/Statement version 1 issued/)).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/tenancies/${TENANCY}/final-statement`);
    expect(JSON.parse(String(init.body))).toEqual({ organizationId: ORG, note: "Refund mailed." });
    expect(refresh).toHaveBeenCalled();
  });

  it("hides staff-only controls from someone who can only read", () => {
    render(<MoveOutPanel moveOut={{ ...base, canEditRule: false, canRecordAddress: false, canIssue: false,
      forwardingAddress: { address: "12 Harbor Street\nSpringfield", providedAt: "2027-02-01T10:00:00Z", firstProvidedAt: "2027-02-01T10:00:00Z", providedByKind: "resident" } }} organizationId={ORG} />);
    expect(screen.queryByRole("button", { name: "Save deadline rule" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Issue final statement" })).toBeNull();
    expect(screen.getByText(/Given by the resident on/)).toBeTruthy();
  });
});
