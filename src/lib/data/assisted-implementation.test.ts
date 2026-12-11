import { beforeEach, expect, it, vi } from "vitest";
import { getAssistedCutoverReview } from "./assisted-implementation";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const receipt = { reviewId: "10000000-0000-4000-8000-000000000002", proofHash: "a".repeat(64),
  recordedAt: "2026-12-11T05:00:00+00:00", current: false };

beforeEach(() => { vi.resetAllMocks(); });

it("retains the exact saved review digest when current evidence is unavailable", async () => {
  rpc.mockResolvedValue({ data: { proof: null, latestReview: { ...receipt, extraMetadata: "ignored" } }, error: null });
  await expect(getAssistedCutoverReview(organizationId)).resolves.toEqual({ proof: null, latestReview: receipt });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_assisted_cutover_review", { p_organization_id: organizationId });
});

it("does not return a saved receipt with an invalid digest", async () => {
  rpc.mockResolvedValue({ data: { proof: null, latestReview: { ...receipt, proofHash: "invalid" } }, error: null });
  await expect(getAssistedCutoverReview(organizationId)).resolves.toBeNull();
});

it("does not expose historical review metadata when the scoped read is denied", async () => {
  rpc.mockResolvedValue({ data: { proof: null, latestReview: receipt }, error: { code: "42501", message: "MFA_REQUIRED" } });
  await expect(getAssistedCutoverReview(organizationId)).resolves.toBeNull();
  expect(rpc).toHaveBeenCalledOnce();
});
