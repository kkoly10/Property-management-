import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResponsiblePersonPanel } from "./responsible-person-panel";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const ORG = "10000000-0000-4000-8000-000000000001";
const REQUEST = "20000000-0000-4000-8000-000000000001";
const COORDINATOR = "30000000-0000-4000-8000-000000000001";
const ME = "30000000-0000-4000-8000-000000000002";
const assignees = {
  maintenanceRequestId: REQUEST, version: 3, assigneeMembershipId: COORDINATOR, canAssign: true,
  items: [
    { membershipId: COORDINATOR, displayName: "Dana Ruiz", roleCode: "maintenance_coordinator", isMe: false },
    { membershipId: ME, displayName: "Sam Lee", roleCode: "org_owner", isMe: true },
  ],
};
const current = { membershipId: COORDINATOR, displayName: "Dana Ruiz", roleCode: "maintenance_coordinator", isMe: false, active: true };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockReset(); });

describe("ResponsiblePersonPanel", () => {
  it("names the responsible person and hands the request over with the version it was read at", async () => {
    const fetchMock = vi.fn(async () => Response.json({ maintenanceRequestId: REQUEST, assigneeMembershipId: ME, version: 4, changed: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ResponsiblePersonPanel organizationId={ORG} requestId={REQUEST} assignee={current} assignees={assignees} disabled={false} />);

    expect(screen.getByText("Dana Ruiz")).toBeTruthy();
    expect(screen.getByText("Maintenance coordinator")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Hand this request to"), { target: { value: ME } });
    fireEvent.click(screen.getByRole("button", { name: "Make responsible" }));

    await waitFor(() => expect(screen.getByText("You are now responsible.")).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/maintenance-requests/${REQUEST}/assignment`);
    expect(JSON.parse(String(init.body))).toEqual({ organizationId: ORG, assigneeMembershipId: ME, expectedVersion: 3 });
    expect((init.headers as Record<string, string>)["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(refresh).toHaveBeenCalled();
  });

  it("shows the server's reason when the change is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Someone else just changed this request. Refresh and try again." }, { status: 409 })));
    render(<ResponsiblePersonPanel organizationId={ORG} requestId={REQUEST} assignee={current} assignees={assignees} disabled={false} />);
    fireEvent.change(screen.getByLabelText("Hand this request to"), { target: { value: ME } });
    fireEvent.click(screen.getByRole("button", { name: "Make responsible" }));
    await waitFor(() => expect(screen.getByText("Someone else just changed this request. Refresh and try again.")).toBeTruthy());
    expect(refresh).not.toHaveBeenCalled();
  });

  it("says what to do when nobody at the property can take maintenance", () => {
    render(<ResponsiblePersonPanel organizationId={ORG} requestId={REQUEST} assignee={null}
      assignees={{ ...assignees, assigneeMembershipId: null, items: [] }} disabled={false} />);
    expect(screen.getByText("No one yet")).toBeTruthy();
    expect(screen.getByText(/Invite a maintenance coordinator or property manager/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make responsible" })).toBeNull();
  });

  it("lets the only eligible person take a request nobody owns yet", () => {
    render(<ResponsiblePersonPanel organizationId={ORG} requestId={REQUEST} assignee={null}
      assignees={{ ...assignees, assigneeMembershipId: null, items: [assignees.items[1]] }} disabled={false} />);
    expect(screen.getByText("No one yet")).toBeTruthy();
    expect(screen.getByText(/Choose who owns this request/)).toBeTruthy();
    expect(screen.queryByText(/Invite a maintenance coordinator/)).toBeNull();
    expect(screen.getByRole("button", { name: "Make responsible" })).toBeTruthy();
  });

  it("needs a second person before a request that has an owner can be handed over", () => {
    render(<ResponsiblePersonPanel organizationId={ORG} requestId={REQUEST} assignee={current}
      assignees={{ ...assignees, items: [assignees.items[0]] }} disabled={false} />);
    expect(screen.queryByRole("button", { name: "Make responsible" })).toBeNull();
  });
});
