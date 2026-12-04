import { describe, expect, it } from "vitest";
import { authEntryLocale, authEntryPath } from "./entry-locale";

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
});
