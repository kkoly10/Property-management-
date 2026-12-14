import "server-only";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const workspaceCaseSchema = z.object({
  workspaceCase: z.object({
    assessmentId: z.uuid(),
    claimedAt: z.iso.datetime({ offset: true }),
    revision: z.int().nonnegative(),
    acceptingValidation: z.boolean(),
    latestValidation: z.object({
      receiptId: z.uuid(),
      importJobId: z.uuid(),
      validationHash: z.string().regex(/^[0-9a-f]{64}$/),
      recordedAt: z.iso.datetime({ offset: true }),
      current: z.boolean(),
    }).nullable(),
  }).nullable(),
});
const progressSchema = z.object({
  claimedAt: z.iso.datetime({ offset: true }).nullable(),
  validationRecordedAt: z.iso.datetime({ offset: true }).nullable(),
  validationCurrent: z.boolean().nullable(),
  cutoverReviewedAt: z.iso.datetime({ offset: true }).nullable().optional(),
});

export async function getAssistedWorkspaceCase(organizationId: string) {
  try {
    const { data, error } = await (await createClient()).rpc("get_assisted_workspace_case", { p_organization_id: organizationId });
    if (error?.message === "MFA_REQUIRED") return { mode: "mfa" } as const;
    if (error?.code === "42501") return { mode: "forbidden" } as const;
    const result = workspaceCaseSchema.safeParse(data);
    if (error || !result.success) return { mode: "error" } as const;
    return { mode: "ready", workspaceCase: result.data.workspaceCase } as const;
  } catch {
    return { mode: "error" } as const;
  }
}

export async function getAssistedStageActorId() {
  try {
    const { data, error } = await (await createClient()).auth.getUser();
    return error ? null : data.user?.id ?? null;
  } catch {
    return null;
  }
}

export async function getAssistedWorkspaceProgress(assessmentId: string) {
  try {
    const { data, error } = await (await createClient()).rpc("get_assessment_workspace_progress", { p_assessment_id: assessmentId });
    const result = progressSchema.safeParse(data);
    return !error && result.success ? result.data : null;
  } catch {
    return null;
  }
}


const cutoverCount = z.int().nonnegative();
const cutoverDigest = z.string().regex(/^[0-9a-f]{64}$/);
const importStageSchema = z.object({
  importStatus: z.enum(["uploaded", "mapping", "validating", "ready", "committing", "completed", "failed", "canceled"]),
  proof: z.object({
    assessmentId: z.uuid(), revision: z.int().positive(), validationReceiptId: z.uuid(), organizationId: z.uuid(),
    importJobId: z.uuid(), importType: z.string(), validationHash: cutoverDigest,
    validatedAt: z.iso.datetime({ offset: true }), sourceVersionId: z.uuid(), sourceSha256: cutoverDigest, proofHash: cutoverDigest,
  }).nullable(),
  latest: z.object({
    actionId: z.uuid(), version: z.int().positive(), state: z.enum(["held", "approved", "canceled"]),
    proofHash: cutoverDigest, current: z.boolean(), recordedAt: z.iso.datetime({ offset: true }),
  }).nullable(),
});

export async function getAssistedImportStage(organizationId: string, importJobId: string) {
  try {
    const { data, error } = await (await createClient()).rpc("get_assisted_import_stage", {
      p_organization_id: organizationId, p_import_job_id: importJobId,
    });
    const result = importStageSchema.safeParse(data);
    return !error && result.success ? result.data : null;
  } catch {
    return null;
  }
}

const cutoverReviewSchema = z.object({
  proof: z.object({
    validationReceiptId: z.uuid(), importJobId: z.uuid(), committedAt: z.iso.datetime({ offset: true }), proofHash: cutoverDigest,
    validationHash: cutoverDigest, sourceDocumentId: z.uuid().optional(), sourceVersionId: z.uuid(), sourceSha256: cutoverDigest,
    reportDocumentId: z.uuid(),
    properties: cutoverCount, units: cutoverCount, tenancies: cutoverCount, scheduledTenancies: cutoverCount,
    cleanAgreements: cutoverCount, openingBalances: cutoverCount, reversedOpeningBalances: cutoverCount,
  }).nullable(),
  latestReview: z.object({
    reviewId: z.uuid(), recordedAt: z.iso.datetime({ offset: true }), proofHash: cutoverDigest, current: z.boolean(),
  }).nullable(),
});

export async function getAssistedCutoverReview(organizationId: string) {
  try {
    const { data, error } = await (await createClient()).rpc("get_assisted_cutover_review", { p_organization_id: organizationId });
    const result = cutoverReviewSchema.safeParse(data);
    return !error && result.success ? result.data : null;
  } catch {
    return null;
  }
}

const possessionStageSchema = z.object({
  propertyId: z.uuid(), propertyName: z.string(), tenancies: cutoverCount, scheduled: cutoverCount,
  cleanAgreements: cutoverCount, version: cutoverCount, state: z.enum(["held", "released"]).nullable(),
  recordedAt: z.iso.datetime({ offset: true }).nullable(),
});
const possessionReceiptSchema = z.object({
  organizationId: z.uuid(), importJobId: z.uuid(), propertyId: z.uuid(),
  stageActionId: z.uuid(), reviewId: z.uuid(), proofHash: cutoverDigest,
  state: z.enum(["held", "released"]), version: z.int().positive(), tenancies: z.int().min(1).max(100),
  recordedAt: z.iso.datetime({ offset: true }),
});

export async function getAssistedPossessionReceipt(organizationId: string, importJobId: string, propertyId: string) {
  try {
    const { data, error } = await (await createClient()).rpc("get_assisted_possession_receipt", {
      p_organization_id: organizationId, p_import_job_id: importJobId, p_property_id: propertyId,
    });
    const result = possessionReceiptSchema.safeParse(data);
    if (!error && result.success && result.data.organizationId === organizationId
      && result.data.importJobId === importJobId && result.data.propertyId === propertyId) return result.data;
  } catch {
    return null;
  }
  return null;
}

const possessionPageSchema = z.object({
  organizationId: z.uuid(), importJobId: z.uuid(), validationReceiptId: z.uuid(),
  items: z.array(possessionStageSchema).max(25), selected: possessionStageSchema.nullable(),
  nextId: z.uuid().nullable(), invalidCursor: z.boolean(),
});

export async function getAssistedPossessionPropertyPage(organizationId: string, importJobId: string, validationReceiptId: string,
  afterId?: string, selectedId?: string) {
  try {
    const { data, error } = await (await createClient()).rpc("get_assisted_possession_property_page", {
      p_organization_id: organizationId, p_import_job_id: importJobId, p_validation_receipt_id: validationReceiptId,
      p_after_property_id: afterId ?? null, p_selected_property_id: selectedId ?? null, p_limit: 25,
    });
    const result = possessionPageSchema.safeParse(data);
    if (!error && result.success && result.data.organizationId === organizationId
      && result.data.importJobId === importJobId && result.data.validationReceiptId === validationReceiptId
      && (!result.data.selected || result.data.selected.propertyId === selectedId)) {
      return result.data.invalidCursor ? { mode: "invalid_cursor" } as const : { mode: "ready", ...result.data } as const;
    }
  } catch {
    return { mode: "unavailable" } as const;
  }
  return { mode: "unavailable" } as const;
}

const possessionDetailSchema = z.object({
  organizationId: z.uuid(), importJobId: z.uuid(), propertyId: z.uuid(), nextId: z.uuid().nullable(),
  items: z.array(z.object({
    tenancyId: z.uuid(), unitCode: z.string(), startsOn: z.iso.date(),
    status: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress", "closed"]),
    stage: z.enum(["held", "released"]).nullable(), cleanAgreement: z.boolean(),
    handover: z.enum(["unplanned", "planned", "no_show", "handed_over"]),
  })).max(25),
});

export async function getAssistedPossessionPropertyDetail(organizationId: string, importJobId: string, propertyId: string, after?: string) {
  try {
    const { data, error } = await (await createClient()).rpc("get_assisted_possession_property_detail", {
      p_organization_id: organizationId, p_import_job_id: importJobId, p_property_id: propertyId,
      p_after_tenancy_id: after ?? null,
    });
    if (error?.code === "22023" && error.message === "ASSISTED_POSSESSION_CURSOR_UNAVAILABLE") {
      return { mode: "invalid_cursor" } as const;
    }
    const result = possessionDetailSchema.safeParse(data);
    if (!error && result.success && result.data.organizationId === organizationId
      && result.data.importJobId === importJobId && result.data.propertyId === propertyId) {
      return { mode: "ready", ...result.data } as const;
    }
  } catch {
    return { mode: "unavailable" } as const;
  }
  return { mode: "unavailable" } as const;
}
