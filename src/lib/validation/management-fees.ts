import { z } from "zod";

const isoDate = z.iso.date();

/** One of three changes to a property's management fee, each sent with an idempotency-key header. */
export const managementFeeCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("policy"), organizationId: z.uuid(),
    feeKind: z.enum(["none", "percent_of_income", "flat_per_period"]),
    rateBps: z.number().int().min(1).max(5000).nullable(),
    flatMinor: z.number().int().min(1).max(100_000_000_000).nullable(),
    expectedVersion: z.number().int().min(0),
  }).refine((input) => (input.feeKind === "percent_of_income") === (input.rateBps !== null)
    && (input.feeKind === "flat_per_period") === (input.flatMinor !== null), "Give a rate for a percent fee or an amount for a flat fee."),
  z.strictObject({
    action: z.literal("post"), organizationId: z.uuid(), periodStart: isoDate, periodEnd: isoDate,
    expectedAmountMinor: z.number().int().positive(),
  }),
  z.strictObject({
    action: z.literal("reverse"), organizationId: z.uuid(), postingId: z.uuid(),
    reason: z.string().trim().min(1, "Say why the fee is being reversed.").max(500),
  }),
]);
export type ManagementFeeCommand = z.infer<typeof managementFeeCommandSchema>;

export const managementFeeQuerySchema = z.strictObject({ organizationId: z.uuid(), periodStart: isoDate, periodEnd: isoDate });
