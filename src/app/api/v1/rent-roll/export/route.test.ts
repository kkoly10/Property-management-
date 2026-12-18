import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), active: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.active }));
vi.mock("@/lib/data/rent-roll", () => ({ getRentRoll: mocks.read, agingRows: () => [] }));

import { GET } from "./route";

const organizationId = "92000000-0000-4000-8000-000000000092";
const get = (query: string) => GET(new Request(`http://localhost/api/v1/rent-roll/export?${query}`));
const report = { organizationId, generatedAt: "2026-12-18T10:00:00Z", units: [], formerTenancies: [] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "u" } }, error: null });
  mocks.active.mockResolvedValue(organizationId);
  mocks.read.mockResolvedValue({ mode: "ready", report });
});

it("downloads the chosen report as a private CSV attachment", async () => {
  const response = await get(`view=aging&organizationId=${organizationId}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toBe('attachment; filename="receivable-aging-2026-12-18.csv"');
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.text()).toMatch(/^Property,Unit,Resident/);
});

it("refuses a bad view, a signed-out caller, another workspace and a caller without finance access", async () => {
  expect((await get(`view=all&organizationId=${organizationId}`)).status).toBe(400);
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  expect((await get(`view=rent-roll&organizationId=${organizationId}`)).status).toBe(401);
  mocks.active.mockResolvedValueOnce("99000000-0000-4000-8000-000000000099");
  expect((await get(`view=rent-roll&organizationId=${organizationId}`)).status).toBe(409);
  mocks.read.mockResolvedValueOnce({ mode: "denied" });
  expect((await get(`view=rent-roll&organizationId=${organizationId}`)).status).toBe(403);
  mocks.read.mockResolvedValueOnce({ mode: "error", requestId: "r" });
  expect((await get(`view=rent-roll&organizationId=${organizationId}`)).status).toBe(503);
});
