import { z } from "zod";

/** What an operator can bill a resident for outside the rent schedule. */
export const tenancyChargeTypes = ["rent", "late_fee", "utility", "parking", "pet_fee", "damage", "cleaning", "other"] as const;
export type TenancyChargeType = (typeof tenancyChargeTypes)[number];
export const tenancyChargeTypeLabels: Record<TenancyChargeType | "opening_balance", string> = {
  rent: "Rent", late_fee: "Late fee", utility: "Utility", parking: "Parking", pet_fee: "Pet fee",
  damage: "Damage", cleaning: "Cleaning", other: "Other", opening_balance: "Opening balance",
};

const isoDate = z.iso.date({ message: "Choose a date." });
const minor = (message: string) => z.number({ message }).int({ message }).min(1, { message }).max(10_000_000_000, { message });

export const postTenancyChargeSchema = z.object({
  organizationId: z.uuid(),
  chargeType: z.enum(tenancyChargeTypes, { message: "Choose what the charge is for." }),
  description: z.string().trim().min(3, { message: "Describe the charge in a few words." }).max(240, { message: "Keep the description under 240 characters." }),
  amountMinor: minor("Enter an amount greater than zero."),
  dueDate: isoDate,
});
export type PostTenancyChargeInput = z.infer<typeof postTenancyChargeSchema>;

export const voidTenancyChargeSchema = z.object({
  organizationId: z.uuid(),
  reason: z.string().trim().min(3, { message: "Say why, for the audit trail." }).max(1000),
  replacementAmountMinor: minor("Enter the new, lower amount.").nullable(),
});
export type VoidTenancyChargeInput = z.infer<typeof voidTenancyChargeSchema>;

export const changeTenancyRentSchema = z.object({
  organizationId: z.uuid(),
  newAmountMinor: minor("Enter the new monthly rent."),
  effectiveOn: isoDate,
});
export type ChangeTenancyRentInput = z.infer<typeof changeTenancyRentSchema>;

export const postedChargeSchema = z.object({ chargeId: z.uuid(), tenancyId: z.uuid(), amountMinor: z.number().int(), status: z.literal("open") });
export const voidedChargeSchema = z.object({ chargeId: z.uuid(), status: z.literal("voided"), replacementChargeId: z.uuid().nullable() });
export const rentChangeReceiptSchema = z.object({ tenancyId: z.uuid(), newAmountMinor: z.number().int(), effectiveOn: isoDate });

const chargeStatus = z.enum(["open", "partially_paid", "paid", "voided", "written_off"]);
export const tenancyLedgerSchema = z.object({
  tenancyId: z.uuid(),
  organizationId: z.uuid(),
  tenancyStatus: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress", "closed"]),
  householdName: z.string(),
  propertyId: z.uuid(),
  propertyName: z.string(),
  unitCode: z.string(),
  propertyTimeZone: z.string(),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  canManage: z.boolean(),
  leaseStartDate: isoDate.nullable(),
  leaseEndDate: isoDate.nullable(),
  monthToMonth: z.boolean(),
  balanceMinor: z.coerce.number().int(),
  rent: z.object({
    scheduleId: z.uuid(), amountMinor: z.coerce.number().int(), cadence: z.string(), dueDay: z.number().int().nullable(),
    nextRunOn: isoDate.nullable(), endsOn: isoDate.nullable(), changeDates: z.array(isoDate),
  }).nullable(),
  pendingRent: z.object({ scheduleId: z.uuid(), amountMinor: z.coerce.number().int(), effectiveOn: isoDate }).nullable(),
  charges: z.array(z.object({
    chargeId: z.uuid(), chargeType: z.string(), description: z.string(), dueDate: isoDate,
    amountMinor: z.coerce.number().int(), paidMinor: z.coerce.number().int(), remainingMinor: z.coerce.number().int(),
    status: chargeStatus, recurring: z.boolean(), canVoid: z.boolean(),
  })),
  chargeCount: z.coerce.number().int(),
  // Added by 20261219070000; absent until that migration reaches the database.
  possessionStart: isoDate.nullish(),
  recurringCharges: z.array(z.object({
    scheduleId: z.uuid(), chargeType: z.string(), description: z.string(), amountMinor: z.coerce.number().int(),
    cadence: z.string(), nextRunOn: isoDate.nullable(), endsOn: isoDate.nullable(),
  })).default([]),
  lateFee: z.object({
    kind: z.enum(["flat", "percent"]), amountMinor: z.coerce.number().int().nullable(), percentBps: z.coerce.number().int().nullable(),
    graceDays: z.coerce.number().int(), effectiveOn: isoDate,
  }).nullish(),
  moveInGap: z.object({ from: isoDate, through: isoDate, monthlyRentMinor: z.coerce.number().int() }).nullish(),
});
export type TenancyLedger = z.infer<typeof tenancyLedgerSchema>;
export type TenancyLedgerCharge = TenancyLedger["charges"][number];

export const setTenancyPaymentRulesSchema = z.object({
  organizationId: z.uuid(),
  onlinePaymentsAllowed: z.boolean(),
  partialPaymentsAllowed: z.boolean(),
  reason: z.string().trim().min(3, { message: "Say why, for the audit trail." }).max(500),
});
export type SetTenancyPaymentRulesInput = z.infer<typeof setTenancyPaymentRulesSchema>;

export const tenancyPaymentRulesSchema = z.object({
  tenancyId: z.uuid(),
  onlinePaymentsAllowed: z.boolean(),
  partialPaymentsAllowed: z.boolean(),
  dueNowMinor: z.coerce.number().int(),
  canManage: z.boolean(),
  updatedAt: z.string().nullable(),
});
export type TenancyPaymentRules = z.infer<typeof tenancyPaymentRulesSchema>;
export const paymentRulesReceiptSchema = z.object({
  tenancyId: z.uuid(), onlinePaymentsAllowed: z.boolean(), partialPaymentsAllowed: z.boolean(), changed: z.boolean(),
});

/** Monthly charges other than rent. Late fees come from the late fee rule; damages are one-off. */
export const recurringChargeTypes = ["parking", "pet_fee", "utility", "cleaning", "other"] as const;
export type RecurringChargeType = (typeof recurringChargeTypes)[number];

export const addRecurringChargeSchema = z.object({
  organizationId: z.uuid(),
  chargeType: z.enum(recurringChargeTypes, { message: "Choose what the charge is for." }),
  description: z.string().trim().max(120, { message: "Keep the description under 120 characters." })
    .refine((value) => value === "" || value.length >= 3, { message: "Describe the charge in a few words, or leave it empty." })
    .transform((value) => value || null),
  amountMinor: minor("Enter an amount greater than zero."),
  firstDueDate: isoDate,
  endsOn: isoDate.nullable(),
}).refine((value) => value.endsOn === null || value.endsOn >= value.firstDueDate, {
  message: "The last month can't be before the first.", path: ["endsOn"],
});
export type AddRecurringChargeInput = z.infer<typeof addRecurringChargeSchema>;
export const recurringChargeReceiptSchema = z.object({
  scheduleId: z.uuid(), tenancyId: z.uuid(), description: z.string(), amountMinor: z.number().int(), firstDueDate: isoDate,
  status: z.literal("active"),
});
export const endRecurringChargeSchema = z.object({ organizationId: z.uuid() });
export const endedRecurringChargeSchema = z.object({ scheduleId: z.uuid(), status: z.literal("ended") });

export const setLateFeeRuleSchema = z.object({
  organizationId: z.uuid(),
  kind: z.enum(["flat", "percent"]).nullable(),
  amountMinor: z.number().int().min(100, { message: "A flat late fee is between $1 and $1,000." })
    .max(100_000, { message: "A flat late fee is between $1 and $1,000." }).nullable(),
  percentBps: z.number().int().min(1, { message: "A percentage late fee is between 0.01% and 20%." })
    .max(2000, { message: "A percentage late fee is between 0.01% and 20%." }).nullable(),
  graceDays: z.number().int().min(0, { message: "Grace days are between 0 and 30." }).max(30, { message: "Grace days are between 0 and 30." }).nullable(),
  acknowledged: z.boolean(),
}).superRefine((value, ctx) => {
  if (value.kind === null) {
    if (value.amountMinor !== null || value.percentBps !== null || value.graceDays !== null) {
      ctx.addIssue({ code: "custom", message: "Turning late fees off takes no amount." });
    }
    return;
  }
  if (value.kind === "flat" && (value.amountMinor === null || value.percentBps !== null)) {
    ctx.addIssue({ code: "custom", message: "Enter the late fee amount.", path: ["amountMinor"] });
  }
  if (value.kind === "percent" && (value.percentBps === null || value.amountMinor !== null)) {
    ctx.addIssue({ code: "custom", message: "Enter the late fee percentage.", path: ["percentBps"] });
  }
  if (value.graceDays === null) ctx.addIssue({ code: "custom", message: "Enter the grace days.", path: ["graceDays"] });
  if (!value.acknowledged) {
    ctx.addIssue({ code: "custom", message: "Confirm the fee follows your lease and local law.", path: ["acknowledged"] });
  }
});
export type SetLateFeeRuleInput = z.infer<typeof setLateFeeRuleSchema>;
export const lateFeeRuleReceiptSchema = z.object({
  tenancyId: z.uuid(), kind: z.enum(["flat", "percent"]).nullable(), effectiveOn: isoDate.nullable(), changed: z.boolean(),
});
