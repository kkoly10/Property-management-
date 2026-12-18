import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/runtime/host", () => ({
  originForAudience: (audience: string) => (audience === "resident" ? "https://crecyliving.com" : "https://owner.crecyos.com"),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const { portalLandingFor } = await import("./portal-landing");

describe("portalLandingFor", () => {
  it("sends a resident to the resident portal home", () => {
    expect(portalLandingFor([{ relationship_type: "resident_person" }])).toBe("https://crecyliving.com/home");
  });

  it("sends an owner to the owner portal", () => {
    expect(portalLandingFor([{ relationship_type: "owner_entity" }])).toBe("https://owner.crecyos.com/owner");
  });

  it("prefers the resident portal for someone who is both", () => {
    expect(portalLandingFor([{ relationship_type: "owner_entity" }, { relationship_type: "resident_person" }]))
      .toBe("https://crecyliving.com/home");
  });

  it("returns null for a new operator with no portal relationship", () => {
    expect(portalLandingFor([])).toBeNull();
    expect(portalLandingFor([{ relationship_type: "vendor_contact" }])).toBeNull();
  });
});
