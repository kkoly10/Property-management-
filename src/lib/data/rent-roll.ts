import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

const minor = z.coerce.number().int();
const tenancySchema = z.object({
  tenancyId: z.uuid(),
  status: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress", "closed"]),
  householdName: z.string(),
  moveInDate: z.string(),
  moveOutDate: z.string().nullable(),
  leaseStartDate: z.string().nullable(),
  leaseEndDate: z.string().nullable(),
  monthToMonth: z.boolean(),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  rentMinor: minor.nullable(),
  rentCadence: z.string().nullable(),
  depositHeldMinor: minor,
  balanceMinor: minor,
  creditMinor: minor,
  aging: z.object({ notDueMinor: minor, days1To30Minor: minor, days31To60Minor: minor, days61To90Minor: minor, over90Minor: minor }),
  oldestDaysLate: z.number().int().nullable(),
});
const unitSchema = z.object({
  propertyId: z.uuid(), propertyName: z.string(), asOf: z.string(),
  unitId: z.uuid(), unitCode: z.string(), unitStatus: z.string(),
  bedrooms: z.coerce.number().nullable(), bathrooms: z.coerce.number().nullable(), squareFeet: z.number().int().nullable(),
  tenancy: tenancySchema.nullable(),
});
const formerSchema = z.object({
  propertyId: z.uuid(), propertyName: z.string(), asOf: z.string(), unitId: z.uuid(), unitCode: z.string(), tenancy: tenancySchema,
});
const reportSchema = z.object({
  organizationId: z.uuid(), generatedAt: z.string(), units: z.array(unitSchema), formerTenancies: z.array(formerSchema),
});

export type RentRollTenancy = z.infer<typeof tenancySchema>;
export type RentRollUnit = z.infer<typeof unitSchema>;
export type RentRollReport = z.infer<typeof reportSchema>;
export type RentRollRead =
  | { mode: "ready" | "setup"; report: RentRollReport }
  | { mode: "denied" }
  | { mode: "too_large" }
  | { mode: "error"; requestId: string };

const aging = (notDue: number, d30: number, d60 = 0, d90 = 0, over90 = 0) =>
  ({ notDueMinor: notDue, days1To30Minor: d30, days31To60Minor: d60, days61To90Minor: d90, over90Minor: over90 });
const previewTenancy = (id: string, name: string, rent: number, held: number, balance: number, agingMinor: RentRollTenancy["aging"], late: number | null): RentRollTenancy => ({
  tenancyId: id, status: "active", householdName: name, moveInDate: "2026-02-01", moveOutDate: null,
  leaseStartDate: "2026-02-01", leaseEndDate: "2027-01-31", monthToMonth: false, currencyCode: "USD",
  rentMinor: rent, rentCadence: "monthly", depositHeldMinor: held, balanceMinor: balance, creditMinor: 0, aging: agingMinor, oldestDaysLate: late,
});
const previewProperty = { propertyId: "00000000-0000-4000-8000-0000000000a1", propertyName: "Maple Court", asOf: "2026-12-18" };
const previewReport: RentRollReport = {
  organizationId: "00000000-0000-4000-8000-000000000000", generatedAt: "2026-12-18T12:00:00Z",
  units: [
    { ...previewProperty, unitId: "00000000-0000-4000-8000-0000000000b1", unitCode: "101", unitStatus: "active", bedrooms: 2, bathrooms: 1, squareFeet: 850,
      tenancy: previewTenancy("00000000-0000-4000-8000-0000000000c1", "Rivera household", 145000, 145000, 0, aging(0, 0), null) },
    { ...previewProperty, unitId: "00000000-0000-4000-8000-0000000000b2", unitCode: "102", unitStatus: "active", bedrooms: 1, bathrooms: 1, squareFeet: 640,
      tenancy: previewTenancy("00000000-0000-4000-8000-0000000000c2", "Chen household", 118000, 118000, 123000, aging(0, 118000, 5000), 34) },
    { ...previewProperty, unitId: "00000000-0000-4000-8000-0000000000b3", unitCode: "103", unitStatus: "active", bedrooms: 1, bathrooms: 1, squareFeet: 640, tenancy: null },
  ],
  formerTenancies: [],
};

/** Every unit with its resident, rent, deposit and what is owed, aged by days late. */
export async function getRentRoll(organizationId: string | null): Promise<RentRollRead> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", report: previewReport };
  if (!organizationId) return { mode: "denied" };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_rent_roll", { p_organization_id: organizationId });
    const code = error?.message ?? "";
    if (code.includes("SCOPE_DENIED")) return { mode: "denied" };
    if (code.includes("REPORT_TOO_LARGE")) return { mode: "too_large" };
    const parsed = reportSchema.safeParse(data);
    if (error || !parsed.success) throw error ?? parsed.error;
    return { mode: "ready", report: parsed.data };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}

/** Every tenancy that owes money or holds a credit: current residents first, then former ones. */
export function agingRows(report: RentRollReport) {
  const current = report.units.flatMap((unit) => unit.tenancy && (unit.tenancy.balanceMinor !== 0 || unit.tenancy.creditMinor !== 0)
    ? [{ propertyName: unit.propertyName, unitCode: unit.unitCode, asOf: unit.asOf, tenancy: unit.tenancy }] : []);
  const former = report.formerTenancies.map((row) => ({ propertyName: row.propertyName, unitCode: row.unitCode, asOf: row.asOf, tenancy: row.tenancy }));
  return [...current, ...former];
}
