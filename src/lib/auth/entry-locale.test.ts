import { describe, expect, it } from "vitest";
import {
  authEntryLocale, authEntryPath, authEntryQueryLocale, authLanguageSwitchPath, entryLocaleToRemember, onboardingEntryPath, pricingReviewPath,
  professionalSignupSignInPath, rememberedEntryLocalePath, resolveEntryLocale, signupSignInNext,
} from "./entry-locale";

describe("account entry locale continuity", () => {
  it("keeps only allowed language and navigation parameters", () => {
    expect(authEntryLocale("es-MX")).toBe("es-MX");
    expect(authEntryLocale("fr-CA")).toBe("en-US");
    expect(authEntryLocale(["es-MX", "en-US"])).toBe("en-US");
    expect(authEntryPath("/login", "es-MX", { next: "/onboarding/continue?path=property_manager", auth_error: "1" }))
      .toBe("/login?next=%2Fonboarding%2Fcontinue%3Fpath%3Dproperty_manager&auth_error=1&lang=es-MX");
    expect(authEntryPath("/login", "en-US", { next: "//elsewhere.invalid", password_reset: "1", session_notice: "other" }))
      .toBe("/login?password_reset=1");
  });

  it("switches signup language with the verified pricing context and no unrelated flags", () => {
    const intent = "20000000-0000-4000-8000-000000000001";
    const signup = { path: "property_manager", pricing: { plan: "pro", country: "MX", period: "annual" }, checkEmail: true, intent } as const;
    const options = { signup, next: "/app", auth_error: "1", session_notice: "1" };
    const expected = `/signup?check_email=1&path=property_manager&plan=pro&country=MX&period=annual&intent=${intent}&auth_error=1`;
    expect(authEntryPath("/signup", "es-MX", options)).toBe(`${expected}&lang=es-MX`);
    expect(authEntryPath("/signup", "en-US", options)).toBe(expected);
    expect(authEntryPath("/signup", "es-MX", { signup: { ...signup, intent: "//other.invalid" } }))
      .toBe("/signup?check_email=1&path=property_manager&plan=pro&country=MX&period=annual&lang=es-MX");
  });

  it("carries only pricing controls, language and workspace choice when reviewing plans", () => {
    const current = { plan: "pro", country: "CA", period: "annual", intent: "discard" } as const;
    expect(pricingReviewPath("es-MX", "property_manager", current)).toBe("/pricing?country=CA&period=annual&path=property_manager&lang=es-MX");
    expect(pricingReviewPath("en-US", null, current)).toBe("/pricing?country=CA&period=annual");
  });

  it("keeps only explicit workspace choice and language when the earlier price is unavailable", () => {
    expect(pricingReviewPath("es-MX", "self_managing")).toBe("/pricing?path=self_managing&lang=es-MX");
    expect(pricingReviewPath("es-MX", null)).toBe("/pricing?lang=es-MX");
    expect(pricingReviewPath("en-US", null)).toBe("/pricing");
  });

  it("preserves the validated signup context on the three signup destinations", () => {
    const intent = "20000000-0000-4000-8000-000000000001";
    expect(onboardingEntryPath(`/onboarding/continue?path=property_manager&intent=${intent}&token_hash=discard#other`, "es-MX"))
      .toBe(`/onboarding/continue?intent=${intent}&path=property_manager&lang=es-MX`);
    expect(onboardingEntryPath("/onboarding/landlord?path=property_manager&intent=invalid", "es-MX"))
      .toBe("/onboarding/landlord?lang=es-MX");
    expect(onboardingEntryPath("/onboarding/organization?path=self_managing&path=property_manager&lang=es-MX", "en-US"))
      .toBe("/onboarding/organization");
    for (const next of ["//others.invalid/onboarding/organization", "/onboarding/organization/extra", "/app", "/auth/../onboarding/organization"]) {
      expect(onboardingEntryPath(next, "es-MX")).toBeNull();
    }
    expect(authEntryQueryLocale(new URLSearchParams("lang=es-MX&lang=es-MX"))).toBe("en-US");
  });

  it.each(["/onboarding/entity", "/onboarding/property", "/app/rentals/new"])("takes only the chosen sign-in language to the exact draft destination %s", (path) => {
    const next = `${path}?lang=es-MX&lang=fr-CA&org=unverified&intent=20000000-0000-4000-8000-000000000001&path=property_manager&entry=sign-in&plan=pro&token_hash=discard#discard`;
    expect(onboardingEntryPath(next, "es-MX")).toBe(`${path}?lang=es-MX`);
    expect(onboardingEntryPath(next, "en-US")).toBe(path);
    expect(onboardingEntryPath(`${path}/extra`, "es-MX")).toBeNull();
    expect(onboardingEntryPath(`/app/../${path.slice(1)}`, "es-MX")).toBeNull();
    expect(onboardingEntryPath(`https://outside.invalid${path}`, "es-MX")).toBeNull();
    expect(onboardingEntryPath(`//outside.invalid${path}`, "es-MX")).toBeNull();
  });

  it("keeps the unpriced sign-in marker only on the exact professional continuation", () => {
    const plain = professionalSignupSignInPath;
    expect(signupSignInNext("property_manager", null)).toBe(plain);
    expect(signupSignInNext(null, null)).toBeUndefined();
    expect(signupSignInNext("self_managing", null)).toBe("/onboarding/landlord");
    expect(signupSignInNext("property_manager", { plan: "pro", country: "CA", period: "annual" }, "invalid")).toBeUndefined();
    expect(onboardingEntryPath(`${plain}&token_hash=discard&lang=fr-CA`, "es-MX")).toBe(`${plain}&lang=es-MX`);
    for (const next of [
      `${plain}&intent=invalid`, `${plain}&intent=`, `${plain}&entry=sign-in`, `${plain}&path=property_manager`,
      plain.replace("property_manager", "self_managing"), "/onboarding/organization?path=property_manager&entry=sign-in",
    ]) expect(onboardingEntryPath(next, "es-MX")).not.toContain("entry=");
    expect(onboardingEntryPath(`https://outside.invalid${plain}`, "es-MX")).toBeNull();
  });
});

describe("the remembered language choice", () => {
  const query = (value: string) => new URLSearchParams(value);

  it("resolves an explicit lang first, then the remembered choice, then English", () => {
    expect(resolveEntryLocale(query("lang=es-MX"), undefined)).toBe("es-MX");
    expect(resolveEntryLocale(query("lang=en-US"), "es-MX")).toBe("en-US");
    // An explicit but unusable lang still wins over the cookie, and resolves to English like it always has.
    expect(resolveEntryLocale(query("lang=fr"), "es-MX")).toBe("en-US");
    expect(resolveEntryLocale(query("lang=es-MX&lang=es-MX"), "es-MX")).toBe("en-US");
    expect(resolveEntryLocale(query("lang="), "es-MX")).toBe("en-US");
    expect(resolveEntryLocale(query("country=CA"), "es-MX")).toBe("es-MX");
    expect(resolveEntryLocale(query(""), undefined)).toBe("en-US");
    expect(resolveEntryLocale(query(""), "en-US")).toBe("en-US");
    expect(resolveEntryLocale(query(""), "fr")).toBe("en-US");
  });

  it("remembers only a change the request states explicitly", () => {
    expect(entryLocaleToRemember(query("lang=es-MX"), undefined)).toBe("es-MX");
    expect(entryLocaleToRemember(query("lang=es-MX"), "es-MX")).toBeNull();
    expect(entryLocaleToRemember(query("lang=en-US"), "es-MX")).toBe("en-US");
    expect(entryLocaleToRemember(query("lang=es-MX&lang=en-US"), "es-MX")).toBe("en-US");
    expect(entryLocaleToRemember(query("lang=en-US"), undefined)).toBeNull();
    expect(entryLocaleToRemember(query("country=CA"), "es-MX")).toBeNull();
    expect(entryLocaleToRemember(query("country=CA"), undefined)).toBeNull();
  });

  it("puts the remembered Spanish back only on entry pages that arrived without lang", () => {
    for (const path of ["/pricing", "/landlords", "/login", "/signup", "/forgot-password", "/reset-password"]) {
      expect(rememberedEntryLocalePath(path, query(""), "es-MX")).toBe(`${path}?lang=es-MX`);
    }
    expect(rememberedEntryLocalePath("/signup", query("path=self_managing&plan=pro"), "es-MX"))
      .toBe("/signup?path=self_managing&plan=pro&lang=es-MX");
    expect(rememberedEntryLocalePath("/login", query("next=%2Fapp"), "es-MX")).toBe("/login?next=%2Fapp&lang=es-MX");
    expect(rememberedEntryLocalePath("/login", query("lang=en-US"), "es-MX")).toBeNull();
    expect(rememberedEntryLocalePath("/login", query("lang=es-MX"), "es-MX")).toBeNull();
    expect(rememberedEntryLocalePath("/login", query(""), undefined)).toBeNull();
    expect(rememberedEntryLocalePath("/login", query(""), "en-US")).toBeNull();
    for (const path of ["/", "/product", "/home", "/app", "/pricing/extra", "/api/v1/rental-applications", "/auth/confirm"]) {
      expect(rememberedEntryLocalePath(path, query(""), "es-MX")).toBeNull();
    }
  });

  it("switches to English explicitly so the remembered Spanish does not come back", () => {
    expect(authLanguageSwitchPath("/login", "en-US")).toBe("/login?lang=en-US");
    expect(authLanguageSwitchPath("/login", "en-US", { next: "/app" })).toBe("/login?next=%2Fapp&lang=en-US");
    expect(authLanguageSwitchPath("/login", "es-MX", { next: "/app" })).toBe(authEntryPath("/login", "es-MX", { next: "/app" }));
    expect(authLanguageSwitchPath("/signup", "en-US", { signup: { path: "self_managing", pricing: null } }))
      .toBe("/signup?path=self_managing&lang=en-US");
  });
});
