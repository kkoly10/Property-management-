import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(),
  redirect: vi.fn(() => { throw new Error("Next.js redirect"); }),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));

import { saveAssistedPossessionStage } from "./actions";

const [organizationId, importJobId, propertyId, reviewId, operationKey, cursor, stageActionId] =
  Array.from({ length: 7 }, (_, index) => `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const proofHash = "a".repeat(64);
const settings = "/settings/assisted-implementation";
const recovery = `${settings}?possessionProperty=${propertyId}&importJob=${importJobId}`;

function input(state: "held" | "released", possessionAfter?: string) {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    organizationId, importJobId, propertyId, reviewId, operationKey, proofHash, state, version: "1", confirmed: "on",
  })) form.set(name, value);
  if (possessionAfter !== undefined) form.set("possessionAfter", possessionAfter);
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { roleCode: "org_owner", organizationId } });
});

it.each([
  ["held", undefined],
  ["released", cursor],
] as const)("returns to the exact property after a confirmed %s receipt", async (state, after) => {
  mocks.rpc.mockResolvedValue({ data: { stageActionId, state, version: 2 }, error: null });
  await expect(saveAssistedPossessionStage({ error: "" }, input(state, after))).rejects.toThrow("Next.js redirect");
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("record_assisted_possession_stage", {
    p_organization_id: organizationId, p_import_job_id: importJobId, p_property_id: propertyId,
    p_review_id: reviewId, p_proof_hash: proofHash, p_expected_version: 1,
    p_state: state, p_confirmed: true, p_operation_key: operationKey,
  });
  expect(mocks.revalidate).toHaveBeenCalledExactlyOnceWith(settings);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(
    `${recovery}${after ? `&possessionAfter=${after}` : ""}#scheduled-possession`,
  );
});

it("keeps the operator on the form when MFA or receipt confirmation fails", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "MFA_REQUIRED" } })
    .mockResolvedValueOnce({ data: { stageActionId, state: "released", version: 3 }, error: null });
  const form = input("released", cursor);
  await expect(saveAssistedPossessionStage({ error: "" }, form)).resolves.toEqual({
    error: "Verify with your authenticator and try again.",
  });
  await expect(saveAssistedPossessionStage({ error: "" }, form)).resolves.toEqual({
    error: "The action could not be confirmed. Retry the same form.",
  });
  expect(mocks.revalidate).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});
