import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { maintenanceCreationRejectedHeader, maintenanceExpectedActorHeader } from "@/lib/api/maintenance-create-contract";
import { AssignVendorForm } from "./assign-vendor-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const ORG = "10000000-0000-4000-8000-000000000001";
const REQUEST = "20000000-0000-4000-8000-000000000001";
const ACTOR = "40000000-0000-4000-8000-000000000001";
const EXISTING = { vendorId: "30000000-0000-4000-8000-000000000001", displayName: "Ready Fix Plumbing", email: null, phoneE164: null, status: "active" };
const workOrder = { workOrderId: "50000000-0000-4000-8000-000000000001", publicReference: "WO-500000000000",
  status: "assigned", ownerApprovalStatus: null };
const vendor = { vendorId: "30000000-0000-4000-8000-0000000000ff", displayName: "Northside Plumbing", status: "active" };
const props = { maintenanceRequestId: REQUEST, organizationId: ORG, actorId: ACTOR, disabled: false };
const rejected = (error: string, status: number) => Response.json({ error }, {
  status, headers: { [maintenanceCreationRejectedHeader]: "true" },
});

type Call = { url: string; body: Record<string, unknown> };

/**
 * One mock for both routes, because the thing under test is what survives BETWEEN them: the vendor is
 * created by one request and the work order by another, and the operator's half-filled form has to
 * live across that boundary.
 */
function mockFetch(vendorOutcomes: boolean[]) {
  const calls: Call[] = [];
  let vendorAttempt = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse((init?.body as string) ?? "{}") });
    if (url === "/api/v1/vendors") {
      const ok = vendorOutcomes[vendorAttempt++] ?? true;
      return ok ? Response.json(vendor, { status: 201 }) : rejected("Check the vendor details.", 400);
    }
    return Response.json({ ...workOrder, status: calls.at(-1)?.body.vendorId ? "assigned" : "draft" }, { status: 201 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

function fillWorkOrder() {
  fireEvent.change(screen.getByLabelText("Official priority"), { target: { value: "high" } });
  fireEvent.change(screen.getByLabelText("Scope of work"), { target: { value: "Diagnose and repair the kitchen sink leak." } });
  fireEvent.change(screen.getByLabelText(/Estimated cost/), { target: { value: "250.50" } });
  fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "CAD" } });
  fireEvent.click(screen.getByLabelText(/Require owner approval/));
}

function fillVendor() {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Northside Plumbing" } });
  fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: "dispatch@example.com" } });
  fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: "+14045551234" } });
}

function expectWorkOrderDraftIntact() {
  expect(screen.getByLabelText("Official priority")).toHaveValue("high");
  expect(screen.getByLabelText("Scope of work")).toHaveValue("Diagnose and repair the kitchen sink leak.");
  expect(screen.getByLabelText(/Estimated cost/)).toHaveValue("250.50");
  expect(screen.getByLabelText("Currency")).toHaveValue("CAD");
  expect(screen.getByLabelText(/Require owner approval/)).toBeChecked();
}

// This project does not enable RTL auto-cleanup, so renders would otherwise accumulate across tests
// and every query would match several mounted forms.
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("AssignVendorForm contextual vendor creation", () => {
  it("lets a technician start an in-house work order with the scope and nothing else", async () => {
    const calls = mockFetch([]);
    render(<AssignVendorForm {...props} vendors={[]} inHouseOnly />);
    expect(screen.getByText("Start the work order")).toBeInTheDocument();
    for (const label of ["Official priority", "Vendor or in-house team", /Estimated cost/, /Require owner approval/]) {
      expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
    }
    fireEvent.change(screen.getByLabelText("Scope of work"), { target: { value: "Replace the kitchen tap cartridge." } });
    fireEvent.click(screen.getByRole("button", { name: "Create work order" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/v1/work-orders");
    expect(calls[0].body).toEqual({ organizationId: ORG, maintenanceRequestId: REQUEST, scope: "Replace the kitchen tap cartridge." });
  });

  it("lets a coordinator limited to some properties assign a vendor but not add one", async () => {
    const calls = mockFetch([]);
    render(<AssignVendorForm {...props} vendors={[EXISTING]} canAddVendor={false} />);
    expect(screen.queryByRole("button", { name: "Add vendor" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Vendor or in-house team"), { target: { value: EXISTING.vendorId } });
    fireEvent.change(screen.getByLabelText("Scope of work"), { target: { value: "Clear the shower drain." } });
    fireEvent.click(screen.getByRole("button", { name: "Create work order" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/v1/work-orders");
    expect(calls[0].body).toMatchObject({ vendorId: EXISTING.vendorId, scope: "Clear the shower drain." });
  });

  it("tells an assign-only coordinator with no vendors to keep it in-house", () => {
    mockFetch([]);
    render(<AssignVendorForm {...props} vendors={[]} canAddVendor={false} />);
    expect(screen.queryByText("New vendor")).not.toBeInTheDocument();
    expect(screen.getByText(/No vendors in this workspace yet/)).toBeVisible();
  });

  it("creates a draft for the in-house team when the vendor directory is empty", async () => {
    const calls = mockFetch([]);
    render(<AssignVendorForm {...props} vendors={[]} />);

    expect(screen.getByRole("combobox", { name: "Vendor or in-house team" })).toHaveValue("");
    expect(screen.getByRole("option", { name: "In-house team" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Scope of work"), { target: { value: "Replace the entry latch." } });
    fireEvent.click(screen.getByRole("button", { name: /create work order/i }));

    await screen.findByText("Assign the draft in-house to schedule the work.");
    expect(calls).toEqual([{
      url: "/api/v1/work-orders",
      body: { organizationId: ORG, maintenanceRequestId: REQUEST, scope: "Replace the entry latch.",
        ownerApprovalRequired: false, officialPriority: "medium" },
    }]);
  });

  it("carries the work-order draft through a failed creation and the retry that succeeds", async () => {
    // The journey this exists for: a brand-new organization, a first maintenance request, and no
    // vendor to assign. Losing the scope and cost on the way to creating one is the defect.
    const calls = mockFetch([false, true]);
    render(<AssignVendorForm {...props} vendors={[]} />);

    expect(screen.getByRole("combobox", { name: "Vendor or in-house team" })).toHaveValue("");

    fillWorkOrder();
    fillVendor();
    fireEvent.click(screen.getByRole("button", { name: /add vendor/i }));

    await waitFor(() => expect(screen.getByText("Check the vendor details.")).toBeInTheDocument());
    expectWorkOrderDraftIntact();
    // The vendor fields are not cleared either: retrying should not mean retyping.
    expect(screen.getByLabelText("Name")).toHaveValue("Northside Plumbing");
    expect(screen.getByLabelText(/^Email/)).toHaveValue("dispatch@example.com");
    expect(screen.getByLabelText(/^Phone/)).toHaveValue("+14045551234");
    expect(screen.getByLabelText("Name")).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: /add vendor/i }));

    const select = await screen.findByRole("combobox", { name: "Vendor or in-house team" });
    expect(select).toHaveValue("30000000-0000-4000-8000-0000000000ff");
    expect(screen.queryByText("New vendor")).toBeNull();
    expectWorkOrderDraftIntact();

    fireEvent.click(screen.getByRole("button", { name: /create work order/i }));
    await screen.findByText(`Work order ${workOrder.publicReference} created`);

    const orderCall = calls.find((call) => call.url === "/api/v1/work-orders");
    expect(orderCall?.body).toMatchObject({
      organizationId: ORG,
      maintenanceRequestId: REQUEST,
      vendorId: "30000000-0000-4000-8000-0000000000ff",
      scope: "Diagnose and repair the kitchen sink leak.",
      officialPriority: "high",
      estimatedCostMinor: 25050,
      currencyCode: "CAD",
      ownerApprovalRequired: true,
    });
  });

  it("does not create a vendor until the vendor form is submitted", async () => {
    const calls = mockFetch([true]);
    render(<AssignVendorForm {...props} vendors={[]} />);

    fillVendor();
    expect(calls).toHaveLength(0);
  });

  it("offers contextual creation when vendors already exist and selects the new one", async () => {
    mockFetch([true]);
    render(<AssignVendorForm {...props} vendors={[EXISTING]} />);

    expect(screen.getByRole("combobox", { name: "Vendor or in-house team" })).toHaveValue(EXISTING.vendorId);
    expect(screen.queryByText("New vendor")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /add vendor/i }));
    fillVendor();
    fireEvent.click(screen.getByRole("button", { name: /add vendor/i }));

    await waitFor(() => expect(screen.getByRole("combobox", { name: "Vendor or in-house team" })).toHaveValue("30000000-0000-4000-8000-0000000000ff"));
    // The vendor already on file is still assignable — creation adds, it does not replace.
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toContain("Ready Fix Plumbing");
  });

  it("moves focus to the field that holds the answer, at each end of the detour", async () => {
    // Opening the panel and closing it are both focus moves. Leaving the caret wherever the collapsed
    // panel used to be means a keyboard operator has to hunt for the form they just asked for, and
    // then hunt again for the selection that was just made on their behalf.
    mockFetch([true]);
    render(<AssignVendorForm {...props} vendors={[EXISTING]} />);

    fireEvent.click(screen.getByRole("button", { name: /add vendor/i }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));

    fillVendor();
    fireEvent.click(screen.getByRole("button", { name: /add vendor/i }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Vendor or in-house team" })));
  });

  it("treats Enter inside a vendor field as adding the vendor, not creating the work order", async () => {
    const calls = mockFetch([true]);
    render(<AssignVendorForm {...props} vendors={[]} />);

    fillWorkOrder();
    fillVendor();
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe("/api/v1/vendors");
  });

  it("labels and describes the contextual vendor fields", () => {
    mockFetch([true]);
    render(<AssignVendorForm {...props} vendors={[]} />);

    expect(screen.getByLabelText("Name")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Phone/)).toHaveAccessibleDescription(/E\.164 format/);
  });
});

describe("AssignVendorForm exact creation recovery", () => {
  it("locks the work-order draft after a gateway interruption, including when a retry is denied", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: "Gateway lost the receipt" }, { status: 502 }))
      .mockResolvedValueOnce(rejected("The work order is unavailable to this account.", 403))
      .mockResolvedValueOnce(Response.json(workOrder, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AssignVendorForm {...props} vendors={[EXISTING]} />);
    fillWorkOrder();
    fireEvent.click(screen.getByRole("button", { name: "Create work order" }));

    await screen.findByText("Work order creation unconfirmed");
    expectWorkOrderDraftIntact();
    expect(screen.getByLabelText("Scope of work")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Vendor or in-house team" })).toBeDisabled();
    expect(screen.queryByText("Work order not created")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry work order confirmation" }));
    await screen.findByText("The work order is unavailable to this account.");
    expect(screen.getByText("Work order creation unconfirmed")).toBeVisible();
    expect(screen.getByLabelText("Official priority")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Retry work order confirmation" }));
    await screen.findByText(`Work order ${workOrder.publicReference} created`);
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ [maintenanceExpectedActorHeader]: ACTOR,
      "idempotency-key": expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(fetchMock.mock.calls).toEqual(Array.from({ length: 3 }, () => fetchMock.mock.calls[0]));
  });

  it("lets an operator correct a verified rejection before creating a new attempt", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(rejected("The selected vendor is unavailable.", 422))
      .mockResolvedValueOnce(Response.json({ ...workOrder, status: "draft" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AssignVendorForm {...props} vendors={[EXISTING]} />);
    fillWorkOrder();
    fireEvent.click(screen.getByRole("button", { name: "Create work order" }));
    await screen.findByText("Work order not created");
    const selected = screen.getByRole("combobox", { name: "Vendor or in-house team" });
    expect(selected).toBeEnabled();
    fireEvent.change(selected, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Create work order" }));
    await screen.findByText("Assign the draft in-house to schedule the work.");
    expect(fetchMock.mock.calls[1][1].headers["idempotency-key"]).not.toBe(fetchMock.mock.calls[0][1].headers["idempotency-key"]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty("vendorId");
  });

  it("confirms the original inline vendor after a malformed receipt without disturbing the work-order draft", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ displayName: vendor.displayName }, { status: 201 }))
      .mockResolvedValueOnce(Response.json(vendor, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AssignVendorForm {...props} vendors={[]} />);
    fillWorkOrder();
    fillVendor();
    fireEvent.click(screen.getByRole("button", { name: "Add vendor" }));
    await screen.findByText("Vendor creation unconfirmed");
    expect(screen.getByLabelText("Name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create work order" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Retry vendor confirmation" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Vendor or in-house team" })).toHaveValue(vendor.vendorId));
    expect(fetchMock.mock.calls).toEqual([fetchMock.mock.calls[0], fetchMock.mock.calls[0]]);
    expectWorkOrderDraftIntact();
  });
});
