import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routeForHost } from "@/lib/runtime/host-routing";
import { classifyHost } from "@/lib/runtime/host";

const created = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/lib/supabase/config", () => ({
  getPublicSupabaseConfig: () => ({ url: "https://project.supabase.co", publishableKey: "sb_publishable_test" }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => {
    created.count += 1;
    return { auth: { getUser: async () => ({ data: { user: { id: "user" } }, error: null }) } };
  },
}));

const { proxy } = await import("@/proxy");

beforeEach(() => {
  created.count = 0;
  vi.stubEnv("NEXT_PUBLIC_MARKETING_ORIGIN", "https://crecyos.com");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.crecyos.com");
  vi.stubEnv("NEXT_PUBLIC_LIVING_ROOT_DOMAIN", "crecyliving.com");
});

describe("host routing", () => {
  it("serves the push service worker unredirected on every recognized surface", () => {
    for (const host of ["app.crecyos.com", "owner.crecyos.com", "crecyliving.com", "harbor.crecyliving.com", "localhost:3000"]) {
      expect(routeForHost(host, "/push-sw.js")).toEqual({ type: "continue" });
    }
    expect(routeForHost("evil.example", "/push-sw.js")).toEqual({ type: "reject" });
  });

  it("serves the marketing homepage on the marketing host", () => {
    expect(routeForHost("crecyos.com", "/")).toEqual({ type: "continue" });
    expect(routeForHost("crecyos.com", "/pricing")).toEqual({ type: "continue" });
    expect(routeForHost("crecyos.com", "/legal/operator-terms")).toEqual({ type: "continue" });
  });

  it("keeps enterprise assessment submission on marketing and review on the operator host", () => {
    const submit = "/api/v1/enterprise-assessments";
    const review = "/platform/assessments";
    expect(routeForHost("crecyos.com", submit)).toEqual({ type: "continue" });
    expect(routeForHost("app.crecyos.com", submit)).toEqual({ type: "reject" });
    expect(routeForHost("rent.crecyos.com", submit)).toEqual({ type: "reject" });
    expect(routeForHost("app.crecyos.com", "/enterprise")).toEqual({
      type: "redirect", location: "https://crecyos.com/enterprise", permanent: false,
    });
    expect(routeForHost("owner.crecyos.com", review)).toEqual({ type: "reject" });
    expect(routeForHost("app.crecyos.com", review)).toEqual({ type: "continue" });
  });

  it("308s www to the bare marketing apex, once", () => {
    const decision = routeForHost("www.crecyos.com", "/pricing");
    expect(decision).toEqual({ type: "redirect", location: "https://crecyos.com/pricing", permanent: true });
    // The destination must not itself redirect, or the pair is a loop.
    expect(routeForHost("crecyos.com", "/pricing")).toEqual({ type: "continue" });
  });

  it("enters Crecy OS on the app host and never the marketing homepage", () => {
    expect(routeForHost("app.crecyos.com", "/")).toEqual({ type: "redirect", location: "/app", permanent: false });
    expect(routeForHost("app.crecyos.com", "/app")).toEqual({ type: "continue" });
    // and the destination does not bounce again
    expect(routeForHost("app.crecyos.com", "/app/portfolio")).toEqual({ type: "continue" });
  });

  it("enters the owner portal on the owner host", () => {
    expect(routeForHost("owner.crecyos.com", "/")).toEqual({ type: "redirect", location: "/owner", permanent: false });
    expect(routeForHost("owner.crecyos.com", "/owner")).toEqual({ type: "continue" });
  });

  it("enters the resident experience on the Living root and on a community host", () => {
    expect(routeForHost("crecyliving.com", "/")).toEqual({ type: "redirect", location: "/home", permanent: false });
    expect(routeForHost("lakewood.crecyliving.com", "/")).toEqual({ type: "redirect", location: "/home", permanent: false });
    expect(routeForHost("park-view.crecyliving.com", "/home")).toEqual({ type: "continue" });
    expect(classifyHost("lakewood.crecyliving.com")).toEqual({ kind: "living-community", community: "lakewood" });
  });

  it("keeps private agreement artifacts on their authenticated product surfaces", () => {
    const path = "/api/v1/rental-agreements/85000000-0000-4000-8000-000000000085/artifacts";
    expect(routeForHost("app.crecyos.com", path, "?surface=operator&kind=source")).toEqual({ type: "continue" });
    expect(routeForHost("crecyliving.com", path, "?surface=participant&kind=evidence")).toEqual({ type: "continue" });
    expect(routeForHost("crecyliving.com", path, "?surface=operator")).toEqual({ type: "reject" });
    expect(routeForHost("crecyos.com", path, "?surface=participant")).toEqual({ type: "reject" });
    expect(routeForHost("rent.crecyos.com", "/documents/agreements")).toEqual({ type: "reject" });
    expect(routeForHost("crecyos.com", "/documents/agreements")).toEqual({ type: "redirect", location: "https://crecyliving.com/documents/agreements", permanent: false });
  });

  it("does not offer self-serve signup to surfaces that arrive by invitation", () => {
    // Residents and owners cannot create their own tenancy or ownership interest, so /signup on
    // their host ends in an organization they would be alone inside. The operator surface keeps it.
    expect(routeForHost("crecyliving.com", "/signup")).toEqual({ type: "redirect", location: "/login", permanent: false });
    expect(routeForHost("lakewood.crecyliving.com", "/signup")).toEqual({ type: "redirect", location: "/login", permanent: false });
    expect(routeForHost("owner.crecyos.com", "/signup")).toEqual({ type: "redirect", location: "/login", permanent: false });
    expect(routeForHost("crecyliving.com", "/signup", "?next=%2Fhome")).toEqual({ type: "redirect", location: "/login?next=%2Fhome", permanent: false });
    // The operator surface is the one that IS self-serve, and localhost must stay developable.
    expect(routeForHost("app.crecyos.com", "/signup")).toEqual({ type: "continue" });
    expect(routeForHost("localhost:3000", "/signup")).toEqual({ type: "continue" });
    // /login itself is untouched on every surface, or the redirect above would loop.
    expect(routeForHost("crecyliving.com", "/login")).toEqual({ type: "continue" });
  });

  it("keeps share links on the dedicated rentals host and nowhere else", () => {
    expect(classifyHost("rent.crecyos.com")).toEqual({ kind: "rentals" });
    expect(routeForHost("rent.crecyos.com", "/")).toEqual({
      type: "redirect", location: "/search", permanent: false,
    });
    expect(routeForHost("rent.crecyos.com", "/search")).toEqual({ type: "continue" });
    expect(routeForHost("crecyos.com", "/search")).toEqual({
      type: "redirect", location: "https://rent.crecyos.com/search", permanent: false,
    });
    expect(routeForHost("rent.crecyos.com", "/l/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
      .toEqual({ type: "continue" });
    expect(routeForHost("crecyos.com", "/l/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
      .toEqual({
        type: "redirect",
        location: "https://rent.crecyos.com/l/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        permanent: false,
      });
    expect(routeForHost("app.crecyos.com", "/l/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
      .toEqual({
        type: "redirect",
        location: "https://rent.crecyos.com/l/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        permanent: false,
      });
    expect(routeForHost("rent.crecyos.com", "/app")).toEqual({
      type: "redirect", location: "https://app.crecyos.com/app", permanent: false,
    });
    expect(routeForHost("rent.crecyos.com", "/not-a-rental-surface")).toEqual({ type: "reject" });
  });

  it("scopes applicant capability endpoints to rentals and lease decisions to the operator host", () => {
    const publicPaths = [
      "/api/v1/rental-applications", "/api/v1/rental-applications/verify",
      "/api/v1/rental-applications/status", "/api/v1/rental-applications/withdraw",
      "/api/v1/rental-applications/recover", "/api/v1/rental-applications/recover/confirm",
    ];
    const operatorPaths = [
      "/api/v1/rental-applications/prepare", "/api/v1/rental-applications/close",
    ];
    const otherHosts = ["app.crecyos.com", "owner.crecyos.com", "crecyos.com",
      "crecyliving.com", "lakewood.crecyliving.com"];
    for (const path of publicPaths) {
      expect(routeForHost("rent.crecyos.com", path), path).toEqual({ type: "continue" });
      for (const host of otherHosts) {
        expect(routeForHost(host, path), `${host}${path}`).toEqual({ type: "reject" });
      }
      expect(routeForHost("localhost:3100", path)).toEqual({ type: "continue" });
    }
    for (const path of operatorPaths) {
      expect(routeForHost("app.crecyos.com", path), path).toEqual({ type: "continue" });
      expect(routeForHost("rent.crecyos.com", path), path).toEqual({ type: "reject" });
      expect(routeForHost("owner.crecyos.com", path), path).toEqual({ type: "reject" });
      expect(routeForHost("localhost:3100", path)).toEqual({ type: "continue" });
    }
    // Preserve other infrastructure endpoints: unrelated webhook routes still work.
    expect(routeForHost("crecyos.com", "/api/internal/notifications/relay")).toEqual({ type: "continue" });
  });

  it("canonicalizes a marketing path reached on a product host back to marketing", () => {
    expect(routeForHost("app.crecyos.com", "/pricing"))
      .toEqual({ type: "redirect", location: "https://crecyos.com/pricing", permanent: false });
    expect(routeForHost("owner.crecyos.com", "/legal"))
      .toEqual({ type: "redirect", location: "https://crecyos.com/legal", permanent: false });
  });

  it("fails safely on an unknown production host, and on reserved Living labels", () => {
    expect(routeForHost("evil.example.com", "/")).toEqual({ type: "reject" });
    expect(routeForHost("", "/")).toEqual({ type: "reject" });
    // Reserved labels must never be mistaken for a community. `www` is the one that is not rejected:
    // it aliases the Living root the same way www.crecyos.com aliases marketing, so it is a root
    // rather than a community named "www".
    for (const label of ["app", "owner", "vendor", "admin", "api", "platform"]) {
      expect(routeForHost(`${label}.crecyliving.com`, "/"), label).toEqual({ type: "reject" });
      expect(classifyHost(`${label}.crecyliving.com`), label).toEqual({ kind: "unknown" });
    }
    expect(classifyHost("www.crecyliving.com")).toEqual({ kind: "living-root" });
    // Nested labels are not a community either.
    expect(routeForHost("a.b.crecyliving.com", "/")).toEqual({ type: "reject" });
    // vendor is reserved and unbuilt.
    expect(routeForHost("vendor.crecyos.com", "/")).toEqual({ type: "reject" });
  });

  it("keeps localhost and Vercel previews working exactly as before", () => {
    for (const host of ["localhost:3000", "127.0.0.1:3000", "property-management-six-plum.vercel.app"]) {
      expect(routeForHost(host, "/"), host).toEqual({ type: "continue" });
      expect(routeForHost(host, "/app"), host).toEqual({ type: "continue" });
    }
  });

  it("serves rental discovery and share pages without constructing a session client or shared cache", async () => {
    for (const path of ["/search", "/l/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]) {
      const response = await proxy(new NextRequest(new URL(path, "https://rent.crecyos.com")));
      expect(response.status, path).toBe(200);
      expect(created.count, path).toBe(0);
      expect(response.headers.get("set-cookie"), path).toBeNull();
      expect(response.headers.get("cache-control"), path).toBe("private, no-store");
    }
  });

  it("canonicalizes marketing /login to the app host WITHOUT constructing a session client", async () => {
    // The redirect has to happen before the Supabase client exists: a response that crossed the
    // session client could carry a rotated Set-Cookie, and this one is a plain cross-host bounce.
    const response = await proxy(new NextRequest(new URL("/login", "https://crecyos.com")));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.crecyos.com/login");
    expect(created.count).toBe(0);
  });

  it("rejects an unknown host at the proxy without constructing a session client", async () => {
    const response = await proxy(new NextRequest(new URL("/", "https://evil.example.com")));
    expect(response.status).toBe(404);
    expect(created.count).toBe(0);
  });
});
