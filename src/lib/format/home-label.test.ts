import { describe, expect, it } from "vitest";
import { homeLabel, isUnitCode, unitLabel } from "./home-label";

describe("home labels", () => {
  it("prefixes unit codes and leaves rental names alone", () => {
    for (const code of ["101", "3B", "A", "PH1", "B-12", "12A"]) expect(isUnitCode(code)).toBe(true);
    for (const name of ["Basement apartment", "Maple Avenue house", "Apt 4", "Suite 200", "#3", "Garden suite 2 rooms", ""]) {
      expect(isUnitCode(name)).toBe(false);
    }
    expect(unitLabel("101")).toBe("Unit 101");
    expect(unitLabel("101", "es-MX")).toBe("Unidad 101");
    expect(unitLabel("Basement apartment")).toBe("Basement apartment");
    expect(unitLabel(null)).toBe("");
  });

  it("names a building unit, a space in a house, and a whole house", () => {
    expect(homeLabel("Maple Court", "101")).toBe("Maple Court · Unit 101");
    expect(homeLabel("Birch Hollow house", "Basement apartment")).toBe("Birch Hollow house · Basement apartment");
    expect(homeLabel("Maple Avenue house", "Maple Avenue house")).toBe("Maple Avenue house");
    expect(homeLabel("Maple Avenue house", "  maple avenue  HOUSE ")).toBe("Maple Avenue house");
    expect(homeLabel("Maple Court", "")).toBe("Maple Court");
    expect(homeLabel("Maple Court", "2", "es-MX", ", ")).toBe("Maple Court, Unidad 2");
    expect(homeLabel("Maple Court", "101", "en", ", ", { midSentence: true })).toBe("Maple Court, unit 101");
  });
});
