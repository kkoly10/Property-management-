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

export const followUpCursor = z.object({
  kind: followUpKind,
  resourceId: z.uuid(),
  dueOn: z.iso.date().nullable(),
});
export type FollowUpCursor = z.infer<typeof followUpCursor>;

export const followUpPage = z.object({
  count: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  items: z.array(followUpCursor.extend({
    requestId: z.uuid().nullable(),
    unitId: z.uuid().nullable(),
    label: z.string(),
    propertyName: z.string(),
    assigneeLabel: z.string().nullable(),
    waitingReason: waitingReason.nullable(),
    overdue: z.boolean(),
  })),
});
