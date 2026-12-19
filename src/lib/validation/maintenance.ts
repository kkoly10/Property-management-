import { z } from "zod";

const unassignedDisposition = z.enum(["resolved_externally", "transferred", "duplicate", "withdrawn"]);

export const unassignedDispositionLabels = {
  resolved_externally: "Resolved outside Crecy",
  transferred: "Transferred to another property team",
  duplicate: "Duplicate request",
  withdrawn: "Withdrawn by the resident",
} satisfies Record<z.infer<typeof unassignedDisposition>, string>;

export const unassignedMaintenanceDispositionSchema = z.object({
  version: z.number().int().positive(),
  canClose: z.boolean(),
  receipt: z.object({
    disposition: unassignedDisposition,
    recordedAt: z.iso.datetime({ offset: true }),
    reason: z.string().nullable(),
  }).nullable(),
});

export const closeUnassignedMaintenanceSchema = z.object({
  organizationId: z.uuid(),
  requestId: z.uuid(),
  version: z.coerce.number().int().min(1).max(2147483646),
  operationKey: z.uuid(),
  disposition: unassignedDisposition,
  reason: z.string().trim().min(3).max(500),
  confirmed: z.literal("on"),
});

const preferredTimeSchema = z.object({
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
}).refine((slot) => new Date(slot.end).getTime() > new Date(slot.start).getTime(), {
  message: "Each preferred window must end after it starts.", path: ["end"],
});

export const submitMaintenanceRequestSchema = z.object({
  tenancyId: z.uuid(),
  category: z.string().trim().min(2).max(80),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(10).max(4000),
  priorityRequested: z.enum(["low", "medium", "high", "emergency"]).optional(),
  accessPermission: z.string().trim().min(2).max(500).optional(),
  preferredTimes: z.array(preferredTimeSchema).max(5).default([]),
  evidenceDocumentIds: z.array(z.uuid()).max(5).refine((items) => new Set(items).size === items.length, "Evidence images must be unique.").default([]),
});

export const maintenanceRequestReceipt = z.object({
  maintenanceRequestId: z.uuid(),
  publicReference: z.string(),
  status: z.literal("new"),
}).refine(({ maintenanceRequestId, publicReference }) =>
  publicReference === `MR-${maintenanceRequestId.replaceAll("-", "").slice(0, 12).toUpperCase()}`);

export const maintenanceRequestRejection = z.object({
  error: z.string().min(1),
  code: z.enum([
    "INVALID_REQUEST", "AUTHENTICATION_REQUIRED", "TENANCY_SCOPE_DENIED", "TENANCY_UNAVAILABLE",
    "MAINTENANCE_RATE_LIMITED", "EVIDENCE_NOT_AVAILABLE", "IDEMPOTENCY_CONFLICT",
  ]),
});

export type MaintenanceRequestReceipt = z.infer<typeof maintenanceRequestReceipt>;
export type MaintenanceRequestRejectionCode = z.infer<typeof maintenanceRequestRejection>["code"];

export const createVendorSchema = z.object({
  organizationId: z.uuid(),
  displayName: z.string().trim().min(1).max(160),
  email: z.email().optional(),
  phoneE164: z.string().regex(/^\+[1-9][0-9]{7,14}$/, "Use E.164 format, e.g. +14045551234.").optional(),
});

/**
 * Vendor update.
 *
 * Every mutable field is required, including the ones that may be null. The command replaces the
 * record rather than merging into it, so an omitted email would be ambiguous — "leave it" and "clear
 * it" would look identical on the wire. Sending `null` explicitly says which one was meant.
 */
export const updateVendorSchema = z.object({
  organizationId: z.uuid(),
  displayName: z.string().trim().min(1).max(160),
  email: z.email().nullable(),
  phoneE164: z.string().regex(/^\+[1-9][0-9]{7,14}$/, "Use E.164 format, e.g. +14045551234.").nullable(),
  status: z.enum(["active", "inactive", "archived"]),
});

export const createAndAssignWorkOrderSchema = z.object({
  organizationId: z.uuid(),
  maintenanceRequestId: z.uuid(),
  vendorId: z.uuid().optional(),
  scope: z.string().trim().min(3).max(2000),
  scheduledStart: z.iso.datetime({ offset: true }).optional(),
  scheduledEnd: z.iso.datetime({ offset: true }).optional(),
  estimatedCostMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  currencyCode: z.enum(["USD", "CAD", "MXN"]).optional(),
  ownerApprovalRequired: z.boolean().default(false),
  officialPriority: z.enum(["low", "medium", "high", "emergency"]).optional(),
}).superRefine((workOrder, context) => {
  if (workOrder.scheduledStart && workOrder.scheduledEnd && new Date(workOrder.scheduledEnd).getTime() <= new Date(workOrder.scheduledStart).getTime()) {
    context.addIssue({ code: "custom", path: ["scheduledEnd"], message: "The visit window must end after it starts." });
  }
  if (workOrder.estimatedCostMinor !== undefined && !workOrder.currencyCode) {
    context.addIssue({ code: "custom", path: ["currencyCode"], message: "Enter the currency for the estimated cost." });
  }
});

export const transitionWorkOrderSchema = z.object({
  expectedVersion: z.number().int().positive(),
  transition: z.enum(["assign_in_house", "accept", "schedule", "start", "complete", "close", "cancel"]),
  reason: z.string().trim().min(3).max(1000).optional(),
  scheduledStart: z.iso.datetime({ offset: true }).optional(),
  scheduledEnd: z.iso.datetime({ offset: true }).optional(),
  actualCostMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  completionSummary: z.string().trim().min(3).max(4000).optional(),
  evidenceDocumentIds: z.array(z.uuid()).max(10).refine((items) => new Set(items).size === items.length, "Evidence files must be unique.").optional(),
}).superRefine((transition, context) => {
  if (transition.transition === "schedule" && (!transition.scheduledStart || !transition.scheduledEnd)) {
    context.addIssue({ code: "custom", path: ["scheduledStart"], message: "A scheduled visit needs a start and end time." });
  }
  if (transition.scheduledStart && transition.scheduledEnd && new Date(transition.scheduledEnd).getTime() <= new Date(transition.scheduledStart).getTime()) {
    context.addIssue({ code: "custom", path: ["scheduledEnd"], message: "The visit window must end after it starts." });
  }
  if (transition.transition === "complete" && !transition.completionSummary) {
    context.addIssue({ code: "custom", path: ["completionSummary"], message: "Describe the completed work." });
  }
  if (transition.transition === "cancel" && !transition.reason) {
    context.addIssue({ code: "custom", path: ["reason"], message: "Explain why the work order is being canceled." });
  }
});

export const ownerApprovalDecisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().trim().min(3).max(1000).optional(),
  expectedVersion: z.number().int().positive(),
}).superRefine((approval, context) => {
  if (approval.decision === "rejected" && !approval.reason) {
    context.addIssue({ code: "custom", path: ["reason"], message: "Explain why this request is being rejected." });
  }
});

export const recordWorkOrderCostSchema = z.object({
  organizationId: z.uuid(),
  expectedActorId: z.uuid().optional(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currencyCode: z.enum(["USD", "CAD", "MXN"]),
  memo: z.string().trim().min(1).max(240).optional(),
});

export const workOrderCostApprovalSchema = recordWorkOrderCostSchema.extend({
  amountMinor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  expectedVersion: z.number().int().positive(),
});

export const workOrderEstimateApprovalSchema = recordWorkOrderCostSchema.extend({
  memo: z.string().trim().min(3).max(240),
  expectedVersion: z.number().int().positive(),
});

export type CreateVendorInput = z.infer<typeof createVendorSchema>;
export type UpdateVendorInput = z.infer<typeof updateVendorSchema>;
export type CreateAndAssignWorkOrderInput = z.infer<typeof createAndAssignWorkOrderSchema>;
export type TransitionWorkOrderInput = z.infer<typeof transitionWorkOrderSchema>;
export type OwnerApprovalDecisionInput = z.infer<typeof ownerApprovalDecisionSchema>;
export type RecordWorkOrderCostInput = z.infer<typeof recordWorkOrderCostSchema>;

/**
 * A note staff write FOR the resident about finished work, separate from the staff-only completion
 * notes. An empty note clears it. The database caps the trimmed text at 1000 characters too.
 */
export const setWorkOrderResidentNoteSchema = z.strictObject({
  organizationId: z.uuid(),
  note: z.string().trim().max(1000, "Keep the note for the resident under 1000 characters."),
});
export type SetWorkOrderResidentNoteInput = z.infer<typeof setWorkOrderResidentNoteSchema>;

/** The owner approval limit, in minor units; null removes it. Matches the database's 0–1e11 range. */
export const setOwnerApprovalLimitSchema = z.strictObject({
  organizationId: z.uuid(),
  thresholdMinor: z.number().int().min(0).max(100_000_000_000).nullable(),
  expectedVersion: z.number().int().positive(),
});
