import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RentalTourItem } from "@/lib/data/rental-tours";
import RentalToursPage from "./page";

const workspace = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/rental-tours", () => ({ getRentalTourWorkspace: workspace }));
vi.mock("@/components/rentals/operator-rental-conversation", () => ({
  OperatorRentalConversation: () => <p>Existing correspondence</p>,
}));
vi.mock("@/components/operations/follow-up-panel", () => ({ FollowUpPanel: () => <p>Follow-up</p> }));
vi.mock("./tour-actions", () => ({ TourActions: () => <button type="button">Manage appointment</button> }));

const organizationId = "a1000000-0000-4000-8000-000000000001";
const unitId = "a1000000-0000-4000-8000-000000000002";
const cursorId = "a1000000-0000-4000-8000-000000000003";
const publicReference = "TOUR-0000000000AF";
const path = `/app/rentals/${unitId}/tours`;
const tour: RentalTourItem = {
  id: cursorId, publicReference, listingId: "a1000000-0000-4000-8000-000000000004", unitId,
  firstName: "Casey", lastName: "Visitor", email: "casey@example.invalid", propertyTimeZone: "America/New_York",
  status: "confirmed", verifiedAt: "2026-11-09T12:00:00Z", confirmedPreferencePosition: 0,
  confirmedStartAt: "2026-12-11T15:00:00Z", confirmedMeetingLocation: "Private entrance", createdAt: "2026-11-09T12:00:00Z",
  appointmentStarted: true, appointmentEnded: true, renterChangePending: false, version: 3, preferences: [],
};
const ready = { mode: "ready", organizationId, unitId, unitName: "101", meetingLocationDefault: "", total: 1, nextId: null, invalidCursor: false };

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

async function open(query: { view?: string; after?: string; ref?: string }) {
  render(await RentalToursPage({ params: Promise.resolve({ unitId }), searchParams: Promise.resolve(query) }));
}

it("keeps the authorized ended tour exact link and renders its scheduled facts without a completion claim", async () => {
  workspace.mockResolvedValueOnce({ ...ready, items: [tour], total: 113 });
  await open({ view: "history" });
  expect(screen.getByText("113 in this view")).toBeVisible();
  expect(screen.getByText("Scheduled time ended")).toBeVisible();
  expect(screen.getByText("Originally confirmed for")).toBeVisible();
  expect(screen.getByText("Meeting location: Private entrance")).toBeVisible();
  expect(screen.getByRole("link", { name: publicReference })).toHaveAttribute("href", `${path}?ref=${publicReference}`);
  expect(screen.queryByRole("button", { name: "Manage appointment" })).not.toBeInTheDocument();

  cleanup();
  workspace.mockResolvedValueOnce({ ...ready, items: [tour] });
  await open({ ref: publicReference });
  expect(screen.getByRole("heading", { name: "Casey Visitor" })).toBeVisible();
  expect(screen.getByText("Existing correspondence")).toBeVisible();
  expect(workspace).toHaveBeenLastCalledWith(unitId, { view: "open", afterId: null, reference: publicReference });
});

it("retains unresolved alternatives on an ended scheduled window without reopening the appointment", async () => {
  workspace.mockResolvedValueOnce({ ...ready, items: [{ ...tour, renterChangePending: true }] });
  await open({ view: "open" });
  expect(screen.getByText("Scheduled time ended")).toBeVisible();
  expect(screen.getByText("New times proposed")).toBeVisible();
  expect(screen.getByText("The renter proposed alternatives. The original scheduled time has ended.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Manage appointment" })).not.toBeInTheDocument();
});

it("offers the first page in the same view when a previously current anchor has ended", async () => {
  workspace.mockResolvedValueOnce({ ...ready, mode: "error", items: [], total: 0, invalidCursor: true });
  await open({ view: "open", after: `open.${cursorId}` });
  expect(screen.getByRole("alert")).toHaveTextContent("This tour page is no longer available.");
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", `${path}?view=open`);
  expect(screen.queryByText("0 in this view")).not.toBeInTheDocument();
});
