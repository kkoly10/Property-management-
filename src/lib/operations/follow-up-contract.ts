import { z } from "zod";

export const followUpKind = z.enum(["work_order", "conversation", "inquiry", "tour"]);
export type FollowUpKind = z.infer<typeof followUpKind>;

export const waitingReasons = {
  resident: "Resident response",
  owner: "Owner response",
  vendor: "Vendor response",
  staff: "Staff response",
  provider: "Provider response",
  other: "Other dependency",
} as const;

export const waitingReason = z.enum(["resident", "owner", "vendor", "staff", "provider", "other"]);

export const followUpDetail = z.object({
  revision: z.number().int().nonnegative(),
  isOpen: z.boolean(),
  assigneeMembershipId: z.uuid().nullable(),
  dueOn: z.iso.date().nullable(),
  waitingReason: waitingReason.nullable(),
  assignmentEnded: z.boolean(),
  candidates: z.array(z.object({
    membershipId: z.uuid(),
    label: z.string(),
    isCurrentUser: z.boolean(),
  })),
});

const writableFollowUpPosition = z.object({
  kind: followUpKind,
  resourceId: z.uuid(),
  dueOn: z.iso.date().nullable(),
});
const inspectionAppointmentPosition = writableFollowUpPosition.extend({
  kind: z.literal("inspection_appointment"),
  dueOn: z.iso.date(),
});

export const followUpCursor = z.discriminatedUnion("kind", [writableFollowUpPosition, inspectionAppointmentPosition]);
export type FollowUpCursor = z.infer<typeof followUpCursor>;

const followUpFields = {
  requestId: z.uuid().nullable(),
  unitId: z.uuid().nullable(),
  label: z.string(),
  propertyName: z.string(),
  assigneeLabel: z.string().nullable(),
  waitingReason: waitingReason.nullable(),
  overdue: z.boolean(),
};
const followUpItem = z.discriminatedUnion("kind", [
  writableFollowUpPosition.extend(followUpFields),
  inspectionAppointmentPosition.extend({
    ...followUpFields,
    requestId: z.null(),
    unitId: z.uuid(),
    waitingReason: z.null(),
    tenancyId: z.uuid(),
    scheduledLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
    timeZone: z.string(),
    startsAt: z.iso.datetime({ offset: true }),
    assignmentEnded: z.boolean(),
  }),
]);
export type FollowUpItem = z.infer<typeof followUpItem>;

export const followUpPage = z.object({
  count: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  items: z.array(followUpItem),
});

export function inspectionAppointmentAnchor(appointmentId: string) {
  return `inspection-appointment-${appointmentId}`;
}
