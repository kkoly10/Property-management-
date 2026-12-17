import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ value: null as { url: string; publishableKey: string } | null }));
const created = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/lib/supabase/config", () => ({
  getPublicSupabaseConfig: () => config.value,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => {
    created.count += 1;
    // A stub that reports a signed-in user, so the redirect path is exercised only by the prefix rule.
    return { auth: { getUser: async () => ({ data: { user: { id: "user" } }, error: null }) } };
  },
}));

const { updateSession } = await import("./proxy");

function request(path: string, origin = "https://crecyos.com") {
  return new NextRequest(new URL(path, origin));
}

afterEach(() => {
  created.count = 0;
});

describe("the session proxy, with Supabase configured", () => {
  config.value = { url: "https://project.supabase.co", publishableKey: "sb_publishable_test" };

  it("treats a marketing PATH on a product host as uncacheable", async () => {
    // Host is consulted before pathname. `/` and `/pricing` are cacheable marketing pages on
    // crecyos.com and nowhere else: on the app, owner or a resident host the same pathname is a
    // product surface, and letting it skip the session client on pathname alone is what would put an
    // authenticated response into a shared cache.
    for (const origin of ["https://app.crecyos.com", "https://owner.crecyos.com", "https://crecyliving.com", "https://lakewood.crecyliving.com"]) {
      created.count = 0;
      const response = await updateSession(request("/", origin));
      expect(created.count, `${origin}/ skipped the session client`).toBe(1);
      expect(response.headers.get("cache-control"), `${origin}/ is not private`).toBe("private, no-store");
    }
  });

  it("never creates a session client for a public page", async () => {
    // This is the load-bearing ordering. createServerClient can rotate the session and write
    // Set-Cookie onto the response; a marketing page is shared-cacheable, so a cached response
    // carrying that header would hand one visitor's session to the next. The page needs no session,
    // so it must not reach the client at all — not merely avoid caching afterwards.
    for (const path of ["/", "/product", "/landlords", "/pricing", "/crecy-living", "/security", "/pilot", "/legal", "/legal/operator-terms"]) {
      const response = await updateSession(request(path));
      expect(created.count, `${path} constructed a session client`).toBe(0);
      expect(response.headers.get("set-cookie"), `${path} carries a cookie`).toBeNull();
      expect(response.headers.get("cache-control"), `${path} is marked uncacheable`).toBeNull();
    }
  });

  it("still creates one for every page that is not public", async () => {
    for (const path of ["/app", "/home", "/login", "/signup", "/invitations/accept", "/api/v1/payments"]) {
      created.count = 0;
      const response = await updateSession(request(path));
      expect(created.count, `${path} skipped the session client`).toBe(1);
      expect(response.headers.get("cache-control"), `${path} is shared-cacheable`).toBe("private, no-store");
    }
  });

  it("sends an unauthenticated visitor to login with a return path, and only for gated routes", async () => {
    const anonymous = { auth: { getUser: async () => ({ data: { user: null }, error: null }) } };
    vi.doMock("@supabase/ssr", () => ({ createServerClient: () => anonymous }));
    vi.resetModules();
    const { updateSession: gated } = await import("./proxy");

    const blocked = await gated(request("/app/properties"));
    expect(blocked.status).toBe(307);
    const location = new URL(blocked.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/app/properties");

    const intent = "20000000-0000-4000-8000-000000000001";
    const setup = await gated(request(`/onboarding/organization?intent=${intent}&path=property_manager&lang=es-MX&token_hash=discard`));
    const setupLogin = new URL(setup.headers.get("location")!);
    expect(setupLogin.pathname).toBe("/login");
    expect(Object.fromEntries(setupLogin.searchParams)).toEqual({
      next: `/onboarding/organization?path=property_manager&intent=${intent}`,
      lang: "es-MX",
    });

    for (const path of ["/onboarding/entity", "/onboarding/property", "/app/rentals/new"]) {
      const bookmark = await gated(request(`${path}?lang=es-MX&intent=${intent}&org=unverified`));
      const login = new URL(bookmark.headers.get("location")!);
      expect(login.pathname).toBe("/login");
      expect([...login.searchParams]).toEqual([["next", path], ["lang", "es-MX"]]);

      const ambiguous = await gated(request(`${path}?lang=es-MX&lang=es-MX`));
      expect([...new URL(ambiguous.headers.get("location")!).searchParams]).toEqual([["next", path]]);
    }

    // The way in must stay open, or nobody can ever authenticate.
    for (const path of ["/login", "/signup", "/invitations/accept", "/documents/secure/token-abc"]) {
      const open = await gated(request(path));
      expect(open.status, `${path} redirected an anonymous visitor`).toBe(200);
    }
    const staffPath = "/settings/team/accept";
    const app = "https://app.crecyos.com";
    const staffEntry = await gated(request(`${staffPath}?token=synthetic&lang=es-MX`, app));
    expect(staffEntry.status).toBe(200);
    expect(staffEntry.headers.get("location")).toBeNull();
    expect(staffEntry.headers.get("cache-control")).toBe("private, no-store");
    for (const path of ["/settings/team", `${staffPath}/history`]) {
      const protectedPage = await gated(request(path, app));
      expect(protectedPage.status).toBe(307);
      expect(new URL(protectedPage.headers.get("location")!).searchParams.get("next")).toBe(path);
    }
    const living = "https://crecyliving.com";
    const agreement = "/documents/agreements/85000000-0000-4000-8000-000000000085";
    for (const path of ["/documents/agreements/claim", agreement + "/claim"]) {
      const open = await gated(request(path, living));
      expect(open.status).toBe(200);
      expect(open.headers.get("cache-control")).toBe("private, no-store");
    }
    for (const path of [agreement, agreement + "/claim/receipt", "/documents/agreements/not-an-id/claim"]) {
      const protectedPage = await gated(request(path, living));
      expect(protectedPage.status).toBe(307);
      expect(new URL(protectedPage.headers.get("location")!).pathname).toBe("/login");
    }
    vi.doUnmock("@supabase/ssr");
    vi.resetModules();
  });
});
