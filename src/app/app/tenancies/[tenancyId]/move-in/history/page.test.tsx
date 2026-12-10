import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TenancyMoveInHistoryPage from "./page";

const mocks = vi.hoisted(() => ({ context: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("Tenancy unavailable"); } }));

const tenancyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const otherTenancy = "30000000-0000-4000-8000-000000000003";
const root = `/app/tenancies/${tenancyId}/move-in`;
const getPage = (before?: string | string[]) => TenancyMoveInHistoryPage({
  params: Promise.resolve({ tenancyId }), searchParams: Promise.resolve({ before }),
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
});
afterEach(cleanup);

it("reads a stable exact-episode page and keeps its next cursor bound to the same tenancy", async () => {
  mocks.rpc.mockResolvedValue({ data: { tenancyId, events: [
    { action: "no_show", date: "2026-12-05", version: 28 },
    { action: "plan", date: "2026-12-05", version: 27 },
  ], nextBeforeVersion: 27 } });
  render(await getPage(`${tenancyId}.29`));

  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("get_tenancy_move_in_history_page", {
    p_organization_id: organizationId, p_tenancy_id: tenancyId, p_before_version: 29, p_limit: 25,
  });
  expect(screen.getAllByRole("listitem").map((event) => event.textContent?.trim())).toEqual([
    "No-show recorded · 2026-12-05", "Appointment set · 2026-12-05",
  ]);
  expect(screen.getByRole("link", { name: "Older handover activity" })).toHaveAttribute("href", `${root}/history?before=${tenancyId}.27`);
  expect(screen.getByRole("link", { name: "Return to recent handover activity" })).toHaveAttribute("href", `${root}#handover-activity`);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it.each([
  { before: "" }, { before: ["1", "2"] }, { before: `${otherTenancy}.29` },
  { before: `${tenancyId}.0` }, { before: `${tenancyId}.2147483648` },
])("declines malformed and cross-episode cursor $before without broadening the query", async ({ before }) => {
  render(await getPage(before));
  expect(screen.getByRole("status")).toHaveTextContent("This handover activity link is unavailable.");
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("offers a return path when the stored history has no matching cursor", async () => {
  mocks.rpc.mockResolvedValue({ error: { code: "22023", message: "INVALID_MOVE_IN_HISTORY_CURSOR" } });
  render(await getPage(`${tenancyId}.99`));
  expect(screen.getByRole("status")).toHaveTextContent("This handover activity link is unavailable.");
  expect(screen.getByRole("link", { name: "Return to recent handover activity" })).toBeVisible();
  expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
});

it("does not disclose move-in history when the scoped tenancy read is denied", async () => {
  mocks.rpc.mockResolvedValue({ error: { code: "P0002" } });
  await expect(getPage()).rejects.toThrow("Tenancy unavailable");
});
