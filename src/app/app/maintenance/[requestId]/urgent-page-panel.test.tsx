import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UrgentPagePanel } from "./urgent-page-panel";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockReset(); });

const page = { pagedNames: ["Morgan Lee"], pagedAtLabel: "Dec 19, 3:02 AM", onCall: true, acknowledgedBy: null, acknowledgedAtLabel: null, escalatedCount: null };
const ids = { requestId: "33333333-3333-4333-8333-333333333333", organizationId: "11111111-1111-4111-8111-111111111111" };

it("says who was paged and answers the page once", async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ acknowledged: true }));
  vi.stubGlobal("fetch", request);
  render(<UrgentPagePanel {...ids} page={page} canAnswer />);
  expect(screen.getByText(/Morgan Lee \(on call\) was paged on Dec 19, 3:02 AM/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "I’m on it" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(request.mock.calls[0][0]).toBe(`/api/v1/maintenance-requests/${ids.requestId}/page`);
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ organizationId: ids.organizationId });
});

it("shows the escalation and who answered", () => {
  const { rerender } = render(<UrgentPagePanel {...ids} page={{ ...page, escalatedCount: 2 }} canAnswer={false} />);
  expect(screen.getByText(/2 managers were paged as backup/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<UrgentPagePanel {...ids} page={{ ...page, acknowledgedBy: "Morgan Lee", acknowledgedAtLabel: "Dec 19, 3:05 AM" }} canAnswer />);
  expect(screen.getByText("Morgan Lee is on it")).toBeVisible();
});
