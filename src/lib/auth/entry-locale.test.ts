import { describe, expect, it } from "vitest";
import { authEntryLocale, authEntryPath, authEntryQueryLocale, onboardingEntryPath, pricingReviewPath, professionalSignupSignInPath, signupSignInNext } from "./entry-locale";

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
