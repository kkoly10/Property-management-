import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it } from "vitest";
import { rememberEntryLocale, rememberedEntryLocaleRedirect } from "./entry-locale-cookie";

function request(path: string, { cookie, method = "GET", origin = "https://app.crecyos.com" }: { cookie?: string; method?: string; origin?: string } = {}) {
  return new NextRequest(new URL(path, origin), { method, headers: cookie ? { cookie } : {} });
}

describe("restoring the remembered language", () => {
  it("redirects an entry page without lang to the same page in Spanish, uncached", () => {
    const response = rememberedEntryLocaleRedirect(request("/signup?path=self_managing", { cookie: "crecy_lang=es-MX" }));
    expect(response?.status).toBe(307);
    expect(response?.headers.get("location")).toBe("https://app.crecyos.com/signup?path=self_managing&lang=es-MX");
    expect(response?.headers.get("cache-control")).toBe("private, no-store");
    expect(rememberedEntryLocaleRedirect(request("/login", { cookie: "crecy_lang=es-MX", method: "HEAD" }))?.status).toBe(307);
  });

  it("leaves explicit choices, other pages, writes and English visitors alone", () => {
    expect(rememberedEntryLocaleRedirect(request("/login?lang=en-US", { cookie: "crecy_lang=es-MX" }))).toBeNull();
    expect(rememberedEntryLocaleRedirect(request("/login", { cookie: "crecy_lang=es-MX", method: "POST" }))).toBeNull();
    expect(rememberedEntryLocaleRedirect(request("/home", { cookie: "crecy_lang=es-MX" }))).toBeNull();
    expect(rememberedEntryLocaleRedirect(request("/login"))).toBeNull();
    expect(rememberedEntryLocaleRedirect(request("/login", { cookie: "crecy_lang=en-US" }))).toBeNull();
  });
});

describe("recording the language choice", () => {
  it("remembers an explicit Spanish choice for a year, first-party only", () => {
    const response = rememberEntryLocale(request("/pricing?lang=es-MX", { origin: "https://crecyos.com" }), NextResponse.next());
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("crecy_lang=es-MX");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Max-Age=31536000");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("forgets Spanish when English is chosen", () => {
    const response = rememberEntryLocale(request("/login?lang=en-US", { cookie: "crecy_lang=es-MX" }), NextResponse.next());
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^crecy_lang=;/);
    expect(cookie).toContain("Max-Age=0");
    expect(cookie).toContain("Path=/");
  });

  it("writes nothing when the choice is unchanged, absent, or not a page read", () => {
    for (const unchanged of [
      request("/pricing?lang=es-MX", { cookie: "crecy_lang=es-MX" }),
      request("/pricing?lang=en-US"),
      request("/pricing", { cookie: "crecy_lang=es-MX" }),
      request("/login?lang=es-MX", { method: "POST" }),
      request("/api/v1/rental-applications?lang=es-MX"),
    ]) {
      const response = rememberEntryLocale(unchanged, NextResponse.next());
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.headers.get("cache-control")).toBeNull();
    }
  });
});
