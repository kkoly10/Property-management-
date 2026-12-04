"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { inspectionPurpose } from "@/lib/tenancies/condition-inspection";

const scope = z.object({ organizationId: z.uuid(), tenancyId: z.uuid() });
const operation = scope.extend({ operationId: z.uuid(), inspectionId: z.uuid() });
const templateAction = z.discriminatedUnion("command", [
  operation.extend({
    command: z.literal("save"),
    sourceVersion: z.string().regex(/^[1-9]\d{0,8}$/).transform(Number),
    name: z.string().trim().min(1).max(80),
  }),
  operation.extend({
    command: z.literal("apply"), templateId: z.uuid(), purpose: inspectionPurpose, observedOn: z.iso.date(),
  }),
  scope.extend({ command: z.literal("archive"), templateId: z.uuid() }),
]);

const errorMessages: Record<string, string> = {
  INSPECTION_INPUT_INVALID: "Choose a valid purpose and observed date.",
  INSPECTION_TEMPLATE_INPUT_INVALID: "Check the template name or selected checklist.",
  INSPECTION_TEMPLATE_LIMIT: "This property has 25 active templates. Archive one before saving another.",
  INSPECTION_TEMPLATE_NAME_USED: "This property already has a template with that name.",
  INSPECTION_TEMPLATE_NOT_FOUND: "This template is no longer available for this property. Reload the checklist list.",
  INSPECTION_TEMPLATE_OPERATION_CONFLICT: "This form was already submitted. Reload before submitting a different request.",
  INSPECTION_TEMPLATE_SCOPE_DENIED: "You need permission to manage leases for this property.",
  INSPECTION_TEMPLATE_WORKSPACE_CLOSED: "This workspace has stopped accepting new work.",
  INSPECTION_VERSION_CONFLICT: "The saved inspection has changed. Reload and check its labels before continuing.",
};

const savedTemplate = z.object({ id: z.uuid(), name: z.string() });
const startedDraft = z.object({ id: z.uuid(), version: z.literal(1), finalizedAt: z.null() });
const archivedTemplate = z.object({ id: z.uuid(), archivedAt: z.string() });

export async function conditionTemplateAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const parsed = templateAction.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { status: "error", message: "Check the required template fields and try again." };
  const input = parsed.data;
  const organizationId = await getActiveOrganizationId();
  if (organizationId !== input.organizationId) return { status: "error", message: "The workspace changed. Reopen the tenancy in its own workspace." };

  const client = await createClient();
  const scopeArgs = { p_organization_id: organizationId, p_tenancy_id: input.tenancyId };
  const path = `/app/tenancies/${input.tenancyId}/inspections`;
  if (input.command === "save") {
    const { data, error } = await client.rpc("save_condition_checklist_template", {
      ...scopeArgs, p_inspection_id: input.inspectionId, p_expected_version: input.sourceVersion,
      p_operation_id: input.operationId, p_name: input.name,
    });
    if (error) return { status: "error", message: errorMessages[error.message] ?? "The template could not be saved." };
    const receipt = savedTemplate.safeParse(data);
    if (!receipt.success || receipt.data.name !== input.name) return { status: "error", message: "The template save could not be confirmed. Retry this form." };
    revalidatePath(path);
    return { status: "success", message: "Checklist template saved for this property." };
  }

  if (input.command === "apply") {
    const { data, error } = await client.rpc("apply_condition_checklist_template", {
      ...scopeArgs, p_template_id: input.templateId, p_inspection_id: input.inspectionId,
      p_operation_id: input.operationId, p_purpose: input.purpose, p_observed_on: input.observedOn,
    });
    if (error) return { status: "error", message: errorMessages[error.message] ?? "The draft could not be created." };
    const receipt = startedDraft.safeParse(data);
    if (!receipt.success || receipt.data.id !== input.inspectionId) return { status: "error", message: "Draft creation could not be confirmed. Retry this form." };
    revalidatePath(path);
    redirect(`${path}?inspection=${input.inspectionId}`);
  }

  const { data, error } = await client.rpc("archive_condition_checklist_template", { ...scopeArgs, p_template_id: input.templateId });
  if (error) return { status: "error", message: errorMessages[error.message] ?? "The template could not be archived." };
  const receipt = archivedTemplate.safeParse(data);
  if (!receipt.success || receipt.data.id !== input.templateId) return { status: "error", message: "The archive could not be confirmed. Retry this form." };
  revalidatePath(path);
  redirect(`${path}?new=1`);
}
