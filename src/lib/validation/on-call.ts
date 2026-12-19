import { z } from "zod";

/** "I'm on it" on a paged emergency. */
export const acknowledgeMaintenancePageSchema = z.object({ organizationId: z.uuid() });

export const scheduleOnCallShiftSchema = z.object({
  organizationId: z.uuid(),
  membershipId: z.uuid({ message: "Choose who is on call." }),
  propertyId: z.uuid().nullable(),
  startsAt: z.iso.datetime({ offset: true, message: "Choose when the shift starts." }),
  endsAt: z.iso.datetime({ offset: true, message: "Choose when the shift ends." }),
}).superRefine((value, context) => {
  const start = Date.parse(value.startsAt);
  const end = Date.parse(value.endsAt);
  if (!(end > start)) context.addIssue({ code: "custom", path: ["endsAt"], message: "The shift must end after it starts." });
  else if (end - start > 14 * 24 * 60 * 60 * 1000) context.addIssue({ code: "custom", path: ["endsAt"], message: "A shift can last up to 14 days." });
});
export type ScheduleOnCallShiftInput = z.infer<typeof scheduleOnCallShiftSchema>;

export const cancelOnCallShiftSchema = z.object({ organizationId: z.uuid() });

export const maintenancePageSchema = z.union([
  z.object({ paged: z.literal(false) }),
  z.object({
    paged: z.literal(true),
    onCall: z.boolean(),
    pagedAt: z.string(),
    pagedNames: z.array(z.string()),
    acknowledgedAt: z.string().nullable(),
    acknowledgedBy: z.string().nullable(),
    escalatedAt: z.string().nullable(),
    escalatedCount: z.coerce.number().int().nonnegative(),
  }),
]);
export type MaintenancePage = z.infer<typeof maintenancePageSchema>;

export const onCallScheduleSchema = z.object({
  timeZone: z.string().min(1),
  canScheduleAllProperties: z.boolean(),
  shifts: z.array(z.object({
    id: z.uuid(),
    membershipId: z.uuid(),
    name: z.string(),
    roleCode: z.string(),
    propertyId: z.uuid().nullable(),
    propertyName: z.string().nullable(),
    startsAt: z.string(),
    endsAt: z.string(),
    onCallNow: z.boolean(),
    canCancel: z.boolean(),
  })),
  people: z.array(z.object({ membershipId: z.uuid(), name: z.string(), roleCode: z.string() })),
  properties: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type OnCallSchedule = z.infer<typeof onCallScheduleSchema>;
export type OnCallShift = OnCallSchedule["shifts"][number];
