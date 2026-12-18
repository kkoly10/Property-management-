import { beforeEach, describe, expect, it, vi } from "vitest";

const store = { get: vi.fn(), delete: vi.fn() };
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => store }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const { keepWorkspaceChoiceOnlyForSameAccount, signedInUserBefore } = await import("./account-switch");

beforeEach(() => {
  store.get.mockReset().mockReturnValue({ value: "workspace-of-the-previous-account" });
  store.delete.mockReset();
});

describe("keepWorkspaceChoiceOnlyForSameAccount", () => {
  it("keeps the remembered workspace when the same account signs in again", async () => {
    await keepWorkspaceChoiceOnlyForSameAccount("user-a", "user-a");
    expect(store.delete).not.toHaveBeenCalled();
  });

  it("forgets it when a different account takes over the browser", async () => {
    await keepWorkspaceChoiceOnlyForSameAccount("user-a", "user-b");
    expect(store.delete).toHaveBeenCalledExactlyOnceWith("crecy_active_organization");
  });

  it("forgets it when there was no session to compare, such as after an expired session", async () => {
    await keepWorkspaceChoiceOnlyForSameAccount(null, "user-b");
    expect(store.delete).toHaveBeenCalledOnce();
  });

  it("does nothing when no workspace was remembered", async () => {
    store.get.mockReturnValue(undefined);
    await keepWorkspaceChoiceOnlyForSameAccount("user-a", "user-b");
    expect(store.delete).not.toHaveBeenCalled();
  });
});

describe("signedInUserBefore", () => {
  it("reads the current account and treats an unreadable session as none", async () => {
    expect(await signedInUserBefore({ auth: { getUser: async () => ({ data: { user: { id: "user-a" } } }) } })).toBe("user-a");
    expect(await signedInUserBefore({ auth: { getUser: async () => { throw new Error("offline"); } } })).toBeNull();
    expect(await signedInUserBefore({ auth: {} })).toBeNull();
  });
});
