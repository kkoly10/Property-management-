import { z } from "zod";

export const inspectionPurpose = z.enum(["move_in", "periodic", "move_out"]);
export const inspectionPurposeLabel = { move_in: "Move-in", periodic: "Periodic", move_out: "Move-out" } as const;
export const inspectionCondition = z.enum(["good", "worn", "needs_attention", "not_assessed"]);
export const inspectionConditionLabel = { good: "Good", worn: "Worn", needs_attention: "Needs attention", not_assessed: "Not assessed" } as const;

const checklistItem = z.object({
  label: z.string().trim().min(1).max(120),
  condition: inspectionCondition,
  notes: z.string().trim().max(500),
});

const inspectionSummary = z.object({
  id: z.uuid(),
  purpose: inspectionPurpose,
  observedOn: z.iso.date(),
  finalizedAt: z.string().nullable(),
});

export const inspectionCursor = z.object({ createdAt: z.iso.datetime({ offset: true }), id: z.uuid() });
export const inspectionWorkspace = z.object({
  canManage: z.boolean(),
  items: z.array(inspectionSummary),
  nextCursor: inspectionCursor.nullable(),
});

export const inspectionDetail = inspectionSummary.extend({
  checklist: z.array(checklistItem).min(1).max(30),
  notes: z.string().max(2000),
  version: z.number().int().positive(),
});
export type InspectionDetail = z.infer<typeof inspectionDetail>;

export const conditionChecklistTemplates = z.array(z.object({
  id: z.uuid(),
  name: z.string().min(1).max(80),
  itemCount: z.number().int().min(1).max(30),
})).max(25);
export type ConditionChecklistTemplate = z.infer<typeof conditionChecklistTemplates>[number];

export const inspectionWrite = inspectionDetail.pick({ id: true, purpose: true, observedOn: true, checklist: true, notes: true }).extend({
  organizationId: z.uuid(),
  tenancyId: z.uuid(),
  operationId: z.uuid(),
  expectedVersion: z.string().regex(/^\d{1,9}$/).transform(Number),
  command: z.enum(["draft", "finalize"]),
});

const inspectionSaveReceipt = z.object({
  id: z.uuid(), version: z.number().int().positive(), finalizedAt: z.iso.datetime({ offset: true }).nullable(),
});

export function readInspectionSaveReceipt(value: unknown, expected: { id: string; expectedVersion: number; finalize: boolean }) {
  const receipt = inspectionSaveReceipt.safeParse(value);
  if (!receipt.success || receipt.data.id !== expected.id || receipt.data.version !== expected.expectedVersion + 1
    || (receipt.data.finalizedAt !== null) !== expected.finalize) return null;
  return receipt.data;
}

const inspectionResponse = z.object({
  decision: z.enum(["acknowledged", "disagreed"]).nullable(),
  comment: z.string().nullable(),
  respondedAt: z.string().nullable(),
});

const inspectionResponseReceipt = inspectionResponse.extend({
  deliveryId: z.uuid(),
  decision: inspectionResponse.shape.decision.unwrap(),
  respondedAt: z.iso.datetime({ offset: true }),
});

export function normalizeInspectionResponseComment(value: string) {
  return value.replace(/\r\n?/g, "\n").trim();
}

export function readInspectionResponseReceipt(value: unknown, expected: {
  deliveryId: string;
  decision: "acknowledged" | "disagreed";
  comment: string;
}) {
  const receipt = inspectionResponseReceipt.safeParse(value);
  if (!receipt.success || receipt.data.deliveryId !== expected.deliveryId || receipt.data.decision !== expected.decision
    || receipt.data.comment !== (normalizeInspectionResponseComment(expected.comment) || null)) return null;
  return receipt.data;
}

export const inspectionDeliveryOptions = z.array(inspectionResponse.extend({
  relationshipId: z.uuid(),
  label: z.string(),
  deliveredAt: z.string().nullable(),
}));

export const inspectionDeliverySummary = z.object({
  deliveryId: z.uuid(),
  purpose: inspectionPurpose,
  observedOn: z.iso.date(),
  deliveredAt: z.iso.datetime({ offset: true }),
});

export const residentInspection = inspectionDeliverySummary.extend({
  ...inspectionResponse.shape,
  checklist: z.array(checklistItem).min(1).max(30),
  notes: z.string().max(2000),
});

const inspectionEvidenceVersion = z.object({
  versionId: z.uuid(),
  title: z.string(),
  version: z.number().int().positive(),
});

export const inspectionEvidence = z.object({
  canAttach: z.boolean(),
  attached: z.array(inspectionEvidenceVersion.extend({ documentId: z.uuid(), available: z.boolean() })),
  choices: z.array(inspectionEvidenceVersion),
});

export const inspectionEvidenceAttachment = z.object({
  organizationId: z.uuid(), tenancyId: z.uuid(), inspectionId: z.uuid(),
  versionId: z.uuid(), expectedActorId: z.uuid(),
});
export type InspectionEvidenceAttachment = z.infer<typeof inspectionEvidenceAttachment>;

export function matchesInspectionEvidenceAttachment(value: unknown, expected: InspectionEvidenceAttachment) {
  const receipt = inspectionEvidenceAttachment.safeParse(value);
  return receipt.success && receipt.data.organizationId === expected.organizationId && receipt.data.tenancyId === expected.tenancyId
    && receipt.data.inspectionId === expected.inspectionId && receipt.data.versionId === expected.versionId
    && receipt.data.expectedActorId === expected.expectedActorId;
}

const repairItemIndex = z.number().int().min(0).max(29);
const repairTitle = z.string().min(3).max(160);
const repairDescription = z.string().min(10).max(4000);
export const inspectionRepairRequestId = z.uuid();
export const inspectionRepairLinks = z.array(z.object({
  itemIndex: repairItemIndex, requestId: inspectionRepairRequestId, reference: z.string(),
}));
export const inspectionRepairSubmission = z.object({
  organizationId: z.uuid(), tenancyId: z.uuid(), inspectionId: z.uuid(), expectedActorId: z.uuid(),
  itemIndex: z.string().regex(/^\d{1,2}$/).transform(Number).pipe(repairItemIndex),
  title: z.string().trim().pipe(repairTitle),
  description: z.string().trim().pipe(repairDescription),
});
export type InspectionRepairSubmission = z.infer<typeof inspectionRepairSubmission>;
const inspectionRepairReceipt = inspectionRepairSubmission.extend({
  itemIndex: repairItemIndex, requestId: inspectionRepairRequestId, title: repairTitle, description: repairDescription,
}).strict();
export type InspectionRepairReceipt = z.infer<typeof inspectionRepairReceipt>;

export function readInspectionRepairReceipt(value: unknown, expected: InspectionRepairSubmission) {
  const parsed = inspectionRepairReceipt.safeParse(value);
  if (!parsed.success) return null;
  const receipt = parsed.data;
  return receipt.organizationId === expected.organizationId && receipt.tenancyId === expected.tenancyId
    && receipt.inspectionId === expected.inspectionId && receipt.expectedActorId === expected.expectedActorId
    && receipt.itemIndex === expected.itemIndex && receipt.title === expected.title && receipt.description === expected.description
    ? receipt : null;
}

const depositNoticeEntry = z.object({
  kind: z.enum(["deduction", "refund", "correction"]),
  amountMinor: z.string().regex(/^\d+$/),
  currency: z.enum(["USD", "CAD", "MXN"]),
  effectiveOn: z.iso.date(),
});

export const depositNoticeLabel = { deduction: "External deduction", refund: "External refund", correction: "Correction" } as const;
export const depositNoticeOptions = z.object({
  entries: z.array(depositNoticeEntry.extend({ id: z.uuid(), version: z.number().int().positive() })),
  recipients: z.array(z.object({ deliveryId: z.uuid(), label: z.string() })),
});
export const depositNoticeSubmission = z.object({
  organizationId: z.uuid(), tenancyId: z.uuid(), inspectionId: z.uuid(), expectedActorId: z.uuid(),
  deliveryId: z.uuid(), entryId: z.uuid(), explanation: z.string().trim().min(10).max(1000),
});
export type DepositNoticeSubmission = z.infer<typeof depositNoticeSubmission>;
export const depositNoticeId = z.uuid();
export type DepositNoticeReceipt = DepositNoticeSubmission & { noticeId: string };
const depositNoticeReceipt = depositNoticeSubmission.extend({
  noticeId: depositNoticeId, explanation: z.string().min(10).max(1000),
}).strict();

export function matchesDepositNoticeReceipt(value: unknown, expected: DepositNoticeSubmission) {
  const parsed = depositNoticeReceipt.safeParse(value);
  if (!parsed.success) return false;
  const receipt = parsed.data;
  return receipt.organizationId === expected.organizationId && receipt.tenancyId === expected.tenancyId
    && receipt.inspectionId === expected.inspectionId && receipt.expectedActorId === expected.expectedActorId
    && receipt.deliveryId === expected.deliveryId && receipt.entryId === expected.entryId
    && receipt.explanation === expected.explanation;
}

export const residentDepositNotices = z.array(depositNoticeEntry.extend({
  id: z.uuid(), explanation: z.string(), correctedNoticeId: z.uuid().nullable(), hasCorrection: z.boolean(),
}));
