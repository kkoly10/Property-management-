import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PropertyManagementFee } from "@/lib/data/management-fees";
import { amountToMinor, ManagementFeePanel, percentToBps } from "./management-fee-panel";

const organizationId = "93000000-0000-4000-8000-000000000093";
const propertyId = "93000000-0000-4000-8000-000000000001";
const base: PropertyManagementFee = {
  propertyId, propertyName: "Maple Court", currencyCode: "USD", localToday: "2026-12-18", canManage: true,
  policy: { version: 2, feeKind: "percent_of_income", rateBps: 800, flatMinor: null, setAt: "2026-11-01T00:00:00Z" },
  quote: { periodStart: "2026-11-01", periodEnd: "2026-11-30", basisMinor: 185000, amountMinor: 14800, postable: true, blockedReason: null, overlappingPosting: null },
  postings: [],
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("reads rates and amounts the way people type them", () => {
  expect(percentToBps("8")).toBe(800);
  expect(percentToBps("8.25%")).toBe(825);
  expect(percentToBps("0")).toBeNull();
  expect(percentToBps("60")).toBeNull();
  expect(amountToMinor("1,250.50")).toBe(125050);
  expect(amountToMinor("0")).toBeNull();
});

it("posts exactly the amount the person saw, then shows the posted fee", async () => {
  const calls: Array<{ method: string; body?: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (init?.method === "POST") return { ok: true, json: async () => ({}) } as Response;
    return { ok: true, json: async () => ({ ...base, quote: { ...base.quote, postable: false, blockedReason: "already_posted" },
      postings: [{ postingId: "93000000-0000-4000-8000-000000000101", periodStart: "2026-11-01", periodEnd: "2026-11-30", basisMinor: 185000,
        amountMinor: 14800, currencyCode: "USD", postedAt: "2026-12-18T10:00:00Z", reversedAt: null, reversalReason: null }] }) } as Response;
  }));
  render(<ManagementFeePanel initial={base} organizationId={organizationId} disabled={false} />);
  expect(screen.getByText("8% of the property's income for each statement period.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Post $148.00 fee" }));
  await screen.findByText("Fee posted. Calculate the statement again to include it; if that period is already finalized, finalize a corrected version.");
  expect(calls[0]).toEqual({ method: "POST", body: { action: "post", organizationId, periodStart: "2026-11-01", periodEnd: "2026-11-30", expectedAmountMinor: 14800 } });
  expect(screen.getByText("A fee is already posted for part of this period.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Reverse" })).toBeInTheDocument();
});

it("asks for a fresh check when the dates change, and refuses a reversal without a reason", async () => {
  vi.stubGlobal("fetch", vi.fn());
  render(<ManagementFeePanel initial={{ ...base, postings: [{ postingId: "93000000-0000-4000-8000-000000000102", periodStart: "2026-10-01",
    periodEnd: "2026-10-31", basisMinor: 100000, amountMinor: 8000, currencyCode: "USD", postedAt: "2026-11-02T10:00:00Z", reversedAt: null, reversalReason: null }] }}
    organizationId={organizationId} disabled={false} />);
  fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-29" } });
  expect(screen.queryByRole("button", { name: /^Post / })).toBeNull();
  expect(screen.getByText("Check the fee for these dates before posting it.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reverse" }));
  fireEvent.click(screen.getByRole("button", { name: "Reverse fee" }));
  await waitFor(() => expect(screen.getByText("Say why the fee is being reversed.")).toBeInTheDocument());
  expect(fetch).not.toHaveBeenCalled();
});

it("shows staff without owner and finance management the fee read-only", () => {
  render(<ManagementFeePanel initial={{ ...base, canManage: false }} organizationId={organizationId} disabled={false} />);
  expect(screen.queryByRole("button", { name: /Post|Save fee/ })).toBeNull();
  expect(screen.getByText(/Only people who manage both owners and finances/)).toBeInTheDocument();
});
