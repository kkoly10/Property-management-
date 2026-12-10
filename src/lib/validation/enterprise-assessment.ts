import { z } from "zod";

export const assessmentRegions = { US: "United States", CA: "Canada", MX: "Mexico", other: "Other" } as const;
export const assessmentUnitRanges = {
  under_500: "Fewer than 500 units",
  "500_to_999": "500–999 units",
  "1000_plus": "1,000+ units",
} as const;
export const assessmentPropertyRanges = {
  "1_to_9": "1–9 properties",
  "10_to_49": "10–49 properties",
  "50_plus": "50+ properties",
  unknown: "Unsure",
} as const;
export const assessmentSystems = {
  spreadsheets: "Spreadsheets",
  property_software: "Property management software",
  manual: "Paper or manual records",
  other: "Other systems",
} as const;
export const assessmentNeeds = {
  migration: "Portfolio and lease import",
  accounting: "Opening balances and reporting",
  staff_access: "Staff access and training",
  security: "Security review",
  integrations: "Integrations",
  rollout: "Phased rollout",
} as const;

const region = z.enum(["US", "CA", "MX", "other"]);
const unitRange = z.enum(["under_500", "500_to_999", "1000_plus"]);
const propertyRange = z.enum(["1_to_9", "10_to_49", "50_plus", "unknown"]);
const currentSystem = z.enum(["spreadsheets", "property_software", "manual", "other"]);
const need = z.enum(["migration", "accounting", "staff_access", "security", "integrations", "rollout"]);

export const assessmentSubmission = z.object({
  companyName: z.string().trim().min(2).max(120),
  contactName: z.string().trim().min(2).max(100),
  contactEmail: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  regions: z.array(region).min(1).max(4),
  unitRange,
  propertyRange,
  currentSystem,
  needs: z.array(need).max(6),
}).strict();
export const assessmentReceipt = z.object({ reference: z.uuid(), receivedAt: z.string() });

export const assessmentStatuses = {
  new: "New", reviewing: "In review", contacted: "Contacted", accepted: "Accepted for validation",
  validation_handoff: "Validation handoff recorded", closed: "Closed", expired: "Expired",
} as const;
const status = z.enum(["new", "reviewing", "contacted", "accepted", "validation_handoff", "closed", "expired"]);
export const assessmentQueue = z.object({
  items: z.array(z.object({
    assessmentId: z.uuid(), companyName: z.string(), unitRange, regions: z.array(region),
    status, assignedTo: z.string().nullable(), createdAt: z.string(),
  })),
});
export const assessmentDetail = assessmentSubmission.extend({
  assessmentId: z.uuid(), status, revision: z.int().positive(), createdAt: z.string(), expiresAt: z.string(),
  acceptedAt: z.string().nullable(), validationHandoffAt: z.string().nullable(),
  assignedActorId: z.uuid().nullable(), canAssign: z.boolean(),
  assignees: z.array(z.object({ actorId: z.uuid(), label: z.string() })),
});

export const assessmentUpdate = z.object({
  assessmentId: z.uuid().toLowerCase(),
  expectedRevision: z.coerce.number().int().positive(),
  action: z.enum(["assign", "contact", "accept", "handoff", "close"]),
  assignedActorId: z.union([z.uuid(), z.literal("")]).transform((value) => value || null),
  operationKey: z.uuid(),
});
export type AssessmentUpdate = z.infer<typeof assessmentUpdate>;

export const assessmentUpdateReceipt = z.object({
  assessmentId: z.uuid(), status: status.exclude(["expired"]), revision: z.int().positive(),
});
