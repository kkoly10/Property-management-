"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const scopeSchema = z.object({
  organizationId: z.uuid(), propertyId: z.uuid(), ownerId: z.uuid(), bookId: z.uuid(), recordId: z.uuid(), operationId: z.uuid(),
  revision: z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number),
  action: z.enum(["recorded", "replaced", "withdrawn"]),
  reason: z.string().trim().max(300).default(""),
});
const reviewSchema = z.object({
  signedOn: z.iso.date(), startsOn: z.iso.date(), endsOn: z.union([z.iso.date(), z.literal("")]), interestId: z.uuid(),
  file: z.string().transform((value) => value.split(":")).pipe(z.tuple([z.uuid(), z.string().regex(/^[0-9a-f]{64}$/)])),
  confirmed: z.literal("on"),
});

const errors: Record<string, string> = {
  MFA_REQUIRED: "Verify with your authenticator before updating agreement evidence.",
  MANAGEMENT_AGREEMENT_SCOPE_DENIED: "This change requires authority for the selected property's ownership, finances, and documents.",
  MANAGEMENT_AGREEMENT_WORKSPACE_READ_ONLY: "Agreement history is read-only in this workspace.",
  OWNER_PLAN_UNAVAILABLE: "The current plan does not allow new agreement evidence.",
  MANAGEMENT_AGREEMENT_DATES_UNAVAILABLE: "Check the signed date and choose the property interest that covers the agreement period.",
  MANAGEMENT_AGREEMENT_CONTEXT_CHANGED: "The property, owner, or accounting book changed. Reload the agreement register.",
  MANAGEMENT_AGREEMENT_PDF_UNAVAILABLE: "Reload the register and review the current clean PDF before saving.",
  MANAGEMENT_AGREEMENT_REVISION_CONFLICT: "The agreement review changed. Reload before saving this update.",
  MANAGEMENT_AGREEMENT_RETRY_CONFLICT: "This retry has different details. Reload before recording a new review.",
  INVALID_MANAGEMENT_AGREEMENT_EVIDENCE: "Check the dates, selected agreement, and review confirmation.",
};

export async function saveManagementAgreementEvidence(_state: { error: string }, form: FormData) {
  const fields = Object.fromEntries(form);
  const parsed = scopeSchema.safeParse(fields);
  if (!parsed.success) return { error: "Check the agreement details before saving." };
  const input = parsed.data;
  const review = input.action === "withdrawn" ? null : reviewSchema.safeParse(fields);
  if (review && !review.success) return { error: "Choose the signed PDF, enter the agreement dates, and confirm your review." };
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== input.organizationId) {
    return { error: "The selected workspace changed. Reopen the management agreements page." };
  }
  const evidence = review?.data;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_management_agreement_evidence", {
    p_organization_id: input.organizationId, p_property_id: input.propertyId, p_owner_entity_id: input.ownerId, p_book_id: input.bookId,
    p_record_id: input.recordId, p_expected_revision: input.revision, p_operation_id: input.operationId, p_action: input.action,
    p_interest_id: evidence?.interestId ?? null, p_document_version_id: evidence?.file[0] ?? null, p_sha256: evidence?.file[1] ?? null,
    p_signed_on: evidence?.signedOn ?? null, p_starts_on: evidence?.startsOn ?? null, p_ends_on: evidence?.endsOn || null,
    p_review_version: evidence ? "management_agreement_evidence@1" : null, p_confirmed: Boolean(evidence), p_reason: input.reason || null,
  });
  const receipt = z.object({ id: z.uuid() }).safeParse(data);
  if (error || !receipt.success) return { error: errors[error?.message ?? ""] ?? "The agreement review could not be confirmed. Retry with the same details." };
  const path = `/app/owners/${input.ownerId}/management-agreements`;
  revalidatePath(path);
  redirect(`${path}?property=${input.propertyId}&saved=${receipt.data.id}`);
}
