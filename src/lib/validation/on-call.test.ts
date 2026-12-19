import { describe, expect, it } from "vitest";
import { maintenancePageSchema, scheduleOnCallShiftSchema } from "./on-call";

const shift = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  membershipId: "22222222-2222-4222-8222-222222222222",
  propertyId: null,
  startsAt: "2026-12-19T22:00:00.000Z",
  endsAt: "2026-12-20T14:00:00.000Z",
};

describe("on-call shifts", () => {
  it("accepts an overnight shift for every property", () => {
    expect(scheduleOnCallShiftSchema.safeParse(shift).success).toBe(true);
  });

  it("rejects a shift that ends first or runs past two weeks", () => {
    expect(scheduleOnCallShiftSchema.safeParse({ ...shift, endsAt: shift.startsAt }).success).toBe(false);
    expect(scheduleOnCallShiftSchema.safeParse({ ...shift, endsAt: "2027-01-03T22:00:01.000Z" }).success).toBe(false);
  });

  it("reads both page states", () => {
    expect(maintenancePageSchema.parse({ paged: false })).toEqual({ paged: false });
    expect(maintenancePageSchema.parse({
      paged: true, onCall: true, pagedAt: "2026-12-19T03:00:00Z", pagedNames: ["Morgan"],
      acknowledgedAt: null, acknowledgedBy: null, escalatedAt: null, escalatedCount: 0,
    })).toMatchObject({ paged: true, pagedNames: ["Morgan"] });
  });
});
