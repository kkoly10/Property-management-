import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { followUpKind, followUpPage } from "@/lib/operations/follow-up-contract";
import { InspectionAppointmentPanel } from "../tenancies/[tenancyId]/inspections/appointment-panel";
import FollowUpsPage from "./page";

const { context, read, appointmentForm } = vi.hoisted(() => ({ context: vi.fn(), read: vi.fn(), appointmentForm: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: context }));
vi.mock("@/lib/operations/follow-ups", () => ({ getOperationalAttentionPage: read }));
vi.mock("../tenancies/[tenancyId]/inspections/appointment-form", () => ({ InspectionAppointmentForm: appointmentForm }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const inspectionAppointmentId = "30000000-0000-4000-8000-000000000003";
const unitId = "40000000-0000-4000-8000-000000000004";
const scheduledLocal = "2026-12-10T09:30";
const startsAt = "2026-12-10T14:30:00+00:00";
const timeZone = "America/New_York";
const appointment = {
  kind: "inspection_appointment" as const, resourceId: inspectionAppointmentId, requestId: null, unitId, tenancyId,
  label: "Move-in inspection appointment", propertyName: "Fixture property", assigneeLabel: null, waitingReason: null,
  dueOn: "2026-12-10", overdue: true, scheduledLocal, startsAt, timeZone, assignmentEnded: true,
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("shows the actual scheduled time and leads to the exact appointment without adding an edit kind", async () => {
  context.mockResolvedValue({ state: "active", active: { organizationId } });
  read.mockResolvedValue({ mode: "ready", ...followUpPage.parse({ count: 2, hasMore: true, items: [appointment] }) });
  render(await FollowUpsPage({ searchParams: Promise.resolve({}) }));

  const link = screen.getByRole("link", { name: /Move-in inspection appointment/ });
  const anchor = `inspection-appointment-${inspectionAppointmentId}`;
  expect(link).toHaveAttribute("href", `/app/tenancies/${tenancyId}/inspections#${anchor}`);
  expect(within(link).getByText("Unassigned · Staff access ended")).toBeVisible();
  expect(within(link).getByText("Overdue · 2026-12-10 09:30 · America/New_York")).toHaveAttribute("datetime", startsAt);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `/app/follow-ups?kind=inspection_appointment&id=${inspectionAppointmentId}&due=2026-12-10`);
  expect(read).toHaveBeenCalledExactlyOnceWith(organizationId, null, "all");
  expect(followUpKind.safeParse(appointment.kind).success).toBe(false);

  render(<InspectionAppointmentPanel organizationId={organizationId} actorId={null} tenancyId={tenancyId} record={null} pageIsOlder={false}
    appointments={{ timeZone, canManage: false, allowedPurposes: [], candidates: [], history: [], nextCursor: null,
      planned: [{ id: inspectionAppointmentId, purpose: "move_in", scheduledLocal, startsAt, timeZone, status: "scheduled", version: 1,
        inspectionId: null, cancellationReason: null, assigneeMembershipId: null, assigneeLabel: null, assignmentEnded: true, episodeEnded: false }],
    }} />);
  expect(screen.getByRole("heading", { name: "Move-in appointment" }).closest("li")).toHaveAttribute("id", anchor);
  expect(appointmentForm).not.toHaveBeenCalled();
});

it("links an open work order to its exact request and follow-up anchor", async () => {
  const requestId = "50000000-0000-4000-8000-000000000005";
  const resourceId = "60000000-0000-4000-8000-000000000006";
  context.mockResolvedValue({ state: "active", active: { organizationId } });
  read.mockResolvedValue({ mode: "ready", ...followUpPage.parse({ count: 1, hasMore: false, items: [{
    kind: "work_order", requestId, resourceId, unitId, label: "Replace valve", propertyName: "Fixture property",
    assigneeLabel: null, waitingReason: null, dueOn: null, overdue: false,
  }] }) });
  render(await FollowUpsPage({ searchParams: Promise.resolve({}) }));

  expect(screen.getByRole("link", { name: /Replace valve/ })).toHaveAttribute("href",
    `/app/maintenance/${requestId}?workOrder=${resourceId}#follow-up-${resourceId}`);
});

it("loads a later page with an exact appointment date and ignores a cursor without one", async () => {
  context.mockResolvedValue({ state: "active", active: { organizationId } });
  read.mockResolvedValue({ mode: "ready", ...followUpPage.parse({ count: 1, hasMore: false, items: [] }) });
  const search = { kind: appointment.kind, id: inspectionAppointmentId };

  const { rerender } = render(await FollowUpsPage({ searchParams: Promise.resolve(search) }));
  expect(screen.getByText(/This page link is invalid/)).toBeVisible();
  expect(read).not.toHaveBeenCalled();

  rerender(await FollowUpsPage({ searchParams: Promise.resolve({ ...search, due: appointment.dueOn }) }));
  expect(read).toHaveBeenCalledExactlyOnceWith(organizationId,
    { kind: appointment.kind, resourceId: inspectionAppointmentId, dueOn: appointment.dueOn }, "all");
  expect(screen.getByText("No more cases on this page.")).toBeVisible();
});

it("offers the first page when a previously valid case no longer anchors the current follow-ups", async () => {
  context.mockResolvedValue({ state: "active", active: { organizationId } });
  read.mockResolvedValue({ mode: "invalid_cursor" });
  render(await FollowUpsPage({ searchParams: Promise.resolve({ kind: "work_order", id: inspectionAppointmentId }) }));

  expect(read).toHaveBeenCalledExactlyOnceWith(organizationId,
    { kind: "work_order", resourceId: inspectionAppointmentId, dueOn: null }, "all");
  expect(screen.getByText(/This page link is invalid or no longer available/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Start at the first page" })).toHaveAttribute("href", "/app/follow-ups");
  expect(screen.queryByText("No more cases on this page.")).not.toBeInTheDocument();
  expect(screen.queryByText("Follow-ups could not be loaded. Refresh to try again.")).not.toBeInTheDocument();
});
