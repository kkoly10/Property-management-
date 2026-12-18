import { z } from "zod";

/** When the deposit clock starts: at move-out, or once the tenant has also given a forwarding address. */
export const depositClockStarts = ["move_out", "later_of_move_out_and_address"] as const;
export type DepositClockStart = (typeof depositClockStarts)[number];
export const depositClockStartLabels: Record<DepositClockStart, string> = {
  move_out: "From the move-out date",
  later_of_move_out_and_address: "From move-out or the forwarding address, whichever is later",
};

export const setDepositRuleSchema = z.object({
  organizationId: z.uuid(),
  returnDays: z.number().int().min(1, { message: "Use 1 to 90 days." }).max(90, { message: "Use 1 to 90 days." }).nullable(),
  clockStart: z.enum(depositClockStarts),
});
export const forwardingAddressSchema = z.object({
  address: z.string().trim().min(10, { message: "Enter the full mailing address." }).max(500),
});
export const issueFinalStatementSchema = z.object({
  organizationId: z.uuid(),
  note: z.string().trim().max(1000).nullable().optional(),
});

const minor = z.coerce.number().int();
export const finalStatementSchema = z.object({
  tenancyId: z.uuid(),
  householdName: z.string().nullable(),
  propertyName: z.string(),
  propertyAddress: z.string().nullable(),
  unitCode: z.string().nullable(),
  currencyCode: z.string().length(3),
  movedOutOn: z.string().nullable(),
  preparedOn: z.string(),
  forwardingAddress: z.string().nullable(),
  deadline: z.object({
    days: z.number().int(), clockStart: z.enum(depositClockStarts), waitingForAddress: z.boolean(),
    startsOn: z.string().nullable(), dueOn: z.string().nullable(),
  }).nullable(),
  deposit: z.object({
    receivedMinor: minor,
    deductions: z.array(z.object({ kind: z.string(), detail: z.string().nullable(), amountMinor: minor, effectiveOn: z.string() })),
    deductedMinor: minor,
    refunds: z.array(z.object({ amountMinor: minor, effectiveOn: z.string(), reference: z.string().nullable() })),
    refundedMinor: minor,
    heldMinor: minor,
  }),
  account: z.object({
    balanceMinor: minor,
    openCharges: z.array(z.object({ description: z.string(), dueDate: z.string(), remainingMinor: minor })),
  }),
  statementId: z.uuid().optional(),
  version: z.number().int().optional(),
  issuedAt: z.string().optional(),
  note: z.string().nullable().optional(),
});
export type FinalStatement = z.infer<typeof finalStatementSchema>;

export const tenancyMoveOutSchema = z.object({
  tenancyId: z.uuid(),
  propertyId: z.uuid(),
  propertyName: z.string(),
  closeoutState: z.enum(["open", "planned", "canceled", "returned"]),
  returnedOn: z.string().nullable(),
  localToday: z.string(),
  rule: z.object({ returnDays: z.number().int().nullable(), clockStart: z.enum(depositClockStarts) }),
  canEditRule: z.boolean(),
  deadline: finalStatementSchema.shape.deadline,
  daysLeft: z.number().int().nullable(),
  forwardingAddress: z.object({
    address: z.string(), providedAt: z.string(), firstProvidedAt: z.string(), providedByKind: z.enum(["resident", "staff"]),
  }).nullable(),
  canRecordAddress: z.boolean(),
  canIssue: z.boolean(),
  preview: finalStatementSchema.nullable(),
  statements: z.array(z.object({ statementId: z.uuid(), version: z.number().int(), issuedAt: z.string() })),
  latestStatement: finalStatementSchema.nullable(),
});
export type TenancyMoveOut = z.infer<typeof tenancyMoveOutSchema>;

export const myMoveOutsSchema = z.array(z.object({
  tenancyId: z.uuid(),
  tenancyStatus: z.string(),
  propertyName: z.string(),
  unitCode: z.string().nullable(),
  plannedReturnOn: z.string().nullable(),
  returnedOn: z.string().nullable(),
  forwardingAddress: z.string().nullable(),
  addressProvidedAt: z.string().nullable(),
  dueOn: z.string().nullable(),
  statement: finalStatementSchema.nullable(),
}));
export type MyMoveOut = z.infer<typeof myMoveOutsSchema>[number];

export const depositRuleReceiptSchema = z.object({
  propertyId: z.uuid(), returnDays: z.number().int().nullable(), clockStart: z.enum(depositClockStarts), changed: z.boolean(),
});
export const forwardingAddressReceiptSchema = z.object({
  tenancyId: z.uuid(), providedByKind: z.enum(["resident", "staff"]), providedAt: z.string(), firstProvidedAt: z.string(), changed: z.boolean(),
});
export const finalStatementReceiptSchema = z.object({
  statementId: z.uuid(), tenancyId: z.uuid(), version: z.number().int(), issuedAt: z.string(),
});
