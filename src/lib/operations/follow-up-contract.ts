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

const followUpSubmission = z.object({
  organizationId: z.uuid(),
  expectedActorId: z.uuid(),
  kind: followUpKind,
  resourceId: z.uuid(),
  requestId: z.uuid().nullable(),
  expectedRevision: z.string().regex(/^\d{1,9}$/).transform(Number),
  operationId: z.uuid(),
  assignee: z.union([z.uuid(), z.literal("")]),
  dueOn: z.union([z.iso.date(), z.literal("")]),
  waiting: z.union([waitingReason, z.literal("")]),
});
export type FollowUpSubmission = z.infer<typeof followUpSubmission>;

export function parseFollowUpSubmission(form: FormData) {
  return followUpSubmission.safeParse({
    organizationId: form.get("organizationId"), expectedActorId: form.get("expectedActorId"),
    kind: form.get("kind"), resourceId: form.get("resourceId"), requestId: form.get("requestId"),
    expectedRevision: form.get("expectedRevision"), operationId: form.get("operationId"),
    assignee: form.get("assignee"), dueOn: form.get("dueOn"), waiting: form.get("waiting"),
  });
}

const followUpStoredValues = followUpDetail.pick({ revision: true, assigneeMembershipId: true, dueOn: true, waitingReason: true });
const followUpSaveReceipt = followUpStoredValues.extend({
  organizationId: z.uuid(),
  actorId: z.uuid(),
  kind: followUpKind,
  resourceId: z.uuid(),
  operationId: z.uuid(),
});

export type FollowUpSaveResult =
  | { status: "confirmed"; receipt: z.infer<typeof followUpSaveReceipt> }
  | { status: "rejected"; message: string }
  | { status: "unconfirmed" };

function matchesFollowUpValues(values: z.infer<typeof followUpStoredValues>, expected: FollowUpSubmission) {
  return values.revision === expected.expectedRevision + 1
    && values.assigneeMembershipId === (expected.assignee || null)
    && values.dueOn === (expected.dueOn || null)
    && values.waitingReason === (expected.waiting || null);
}

export function readFollowUpStoredValues(value: unknown, expected: FollowUpSubmission) {
  const result = followUpStoredValues.safeParse(value);
  return result.success && matchesFollowUpValues(result.data, expected) ? result.data : null;
}

export function confirmsFollowUpSave(value: unknown, expected: FollowUpSubmission) {
  const receipt = followUpSaveReceipt.safeParse(value);
  return receipt.success && receipt.data.organizationId === expected.organizationId
    && receipt.data.actorId === expected.expectedActorId
    && receipt.data.kind === expected.kind
    && receipt.data.resourceId === expected.resourceId
    && receipt.data.operationId === expected.operationId
    && matchesFollowUpValues(receipt.data, expected);
}

export function followUpAnchor(resourceId: string) {
  return `follow-up-${resourceId}`;
}

const writableFollowUpPosition = z.object({
  kind: followUpKind,
  resourceId: z.uuid(),
  dueOn: z.iso.date().nullable(),
});
const inspectionAppointmentPosition = writableFollowUpPosition.extend({
  kind: z.literal("inspection_appointment"),
  dueOn: z.iso.date(),
});

export const followUpFilter = z.enum(["all", "overdue", "waiting"]);
export type FollowUpFilter = z.infer<typeof followUpFilter>;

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
