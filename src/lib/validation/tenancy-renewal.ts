import { z } from "zod";

const date = z.iso.date();
const scope = { organizationId: z.uuid(), operationKey: z.uuid() };
const renewalPeriod = { startOn: date, endOn: date };
const renewalState = z.enum(["scheduled", "effective", "canceled"]);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const amendedRent = z.object({ amountMinor: z.string().regex(/^\d+$/), approvalRevision: revision });
export const renewalCommand = z.discriminatedUnion("action", [
  z.strictObject({ ...scope, action: z.literal("schedule"), priorLeaseId: z.uuid(), endOn: date, firstChargeOn: date.nullable(),
    documentVersionId: z.uuid(), confirmed: z.literal(true),
    amendedRent: z.strictObject({ amountMinor: z.number().int().positive().safe(), expectedRevision: revision }).optional() }),
  z.strictObject({ ...scope, action: z.literal("apply"), renewalId: z.uuid(), approvalRevision: revision.optional() }),
  z.strictObject({ ...scope, action: z.literal("cancel"), renewalId: z.uuid(), approvalRevision: revision.optional() }),
]);
export type RenewalCommand = z.infer<typeof renewalCommand>;
export const renewalReceipt = z.object({
  ...renewalPeriod, tenancyId: z.uuid(), renewalId: z.uuid(), state: renewalState, leaseId: z.uuid().nullable(),
  amendedRent: amendedRent.optional(),
});
export const tenancyRenewal = z.object({
  tenancyId: z.uuid(),
  tenancyStatus: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress", "closed"]),
  householdName: z.string(),
  propertyName: z.string(),
  currentLeaseId: z.uuid(),
  currentStart: date,
  currentEnd: date.nullable(),
  renewalStart: date.nullable(),
  localToday: date,
  rentMinor: z.string().regex(/^\d+$/),
  currency: z.enum(["USD", "CAD", "MXN"]),
  cadence: z.string(),
  firstContinuingChargeOn: date.nullable(),
  canManage: z.boolean(),
  canSchedule: z.boolean(),
  rentChange: z.object({ revision: revision.nullable(), mfaVerified: z.boolean() }).nullish(),
  documents: z.array(z.object({ id: z.uuid(), documentId: z.uuid().optional(), label: z.string() })),
  renewals: z.array(z.object({ ...renewalPeriod, id: z.uuid(), state: renewalState, firstChargeOn: date.nullable(),
    priorStart: date, priorEnd: date, amendedRent: amendedRent.optional(),
    signedDocument: z.object({ documentId: z.uuid(), versionId: z.uuid() }).nullish() })),
});
export type TenancyRenewal = z.infer<typeof tenancyRenewal>;
