import { beforeEach, expect, it, vi } from "vitest";
import TeamSettingsPage from "./page";

const { getActiveOrganizationId, getStaffWorkspace, redirect } = vi.hoisted(() => ({
  getActiveOrganizationId: vi.fn(),
  getStaffWorkspace: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`REDIRECT:${path}`); }),
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/data/staff", () => ({ getStaffWorkspace }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));

const current = "a9000000-0000-4000-8000-000000000010";
const previous = "a9000000-0000-4000-8000-000000000011";

beforeEach(() => vi.clearAllMocks());

it.each([current, null])("returns stale team setup to the dashboard when current workspace is %s", async (workspace) => {
  getActiveOrganizationId.mockResolvedValueOnce(workspace);
  await expect(TeamSettingsPage({ searchParams: Promise.resolve({ workspace: previous, lang: "es-MX" }) }))
    .rejects.toThrow("REDIRECT:/app?lang=es-MX");
  expect(getStaffWorkspace).not.toHaveBeenCalled();
});
