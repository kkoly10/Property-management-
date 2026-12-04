"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { entityBookSchema, entityBookDraftSchema } from "@/lib/validation/onboarding";
import type { EntitySetupActionState } from "./setup-state";
import { z } from "zod";

const setupContext = z.object({
  organizationId: z.uuid(),
  revision: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(2147483646)),
});

function setupError(code: string) {
  if (code === "WORKSPACE_SETUP_REVISION_CHANGED") return "The draft changed in another tab or device. Reload to review the latest saved version.";
  if (code === "WORKSPACE_BOOK_ALREADY_SETUP") return "This workspace already has an accounting book. Continue to portfolio setup.";
  if (code === "IDEMPOTENCY_CONFLICT") return "This operation was already used with different details. Reload before trying again.";
  if (code === "WORKSPACE_SETUP_UNAVAILABLE") return "Workspace setup is no longer available to your account.";
  return "The setup changes could not be confirmed. Retry or reload to check your progress.";
}

export async function createEntityBookAction(previous: EntitySetupActionState, formData: FormData): Promise<EntitySetupActionState> {
  const fields = Object.fromEntries(formData);
  const context = setupContext.safeParse(fields);
  const revision = previous.revision;
  if (!context.success) {
    return { status: "error", revision, message: "Open setup from your selected workspace." };
  }
  const expectedOrganizationId = context.data.organizationId;
  const saving = formData.get("saveDraft") === "yes";
  const draft = saving ? entityBookDraftSchema.safeParse(fields) : null;
  if (draft && !draft.success) {
    return { status: "error", revision, message: "Check the highlighted fields.", fieldErrors: draft.error.flatten().fieldErrors };
  }
  const create = saving ? null : entityBookSchema.safeParse(fields);
  if (create && !create.success) {
    return { status: "error", revision, message: "Check the highlighted fields.", fieldErrors: create.error.flatten().fieldErrors };
  }

  try {
    const activeOrganizationId = await getActiveOrganizationId();
    if (activeOrganizationId !== expectedOrganizationId) {
      return { status: "error", revision, message: "Your selected workspace changed. Return to workspace setup and try again." };
    }
    const supabase = await createClient();
    if (draft?.success) {
      const { data, error } = await supabase.rpc("save_workspace_book_setup_draft", {
        p_organization_id: expectedOrganizationId,
        p_expected_revision: context.data.revision,
        p_fields: draft.data,
      });
      if (error) return { status: "error", revision, message: setupError(error.message) };
      const saved = z.object({ revision: z.number().int().positive() }).safeParse(data);
      if (!saved.success) return { status: "error", revision, message: "Reload to check whether your draft was saved." };
      return { status: "success", message: "Draft saved. You can continue from this workspace on another device.", revision: saved.data.revision };
    }
    if (!create?.success) return { status: "error", revision, message: "Check the accounting book details." };

    const { error } = await supabase.rpc("complete_workspace_book_setup", {
      p_organization_id: expectedOrganizationId,
      p_expected_revision: context.data.revision,
      p_legal_name: create.data.legalName,
      p_display_name: create.data.displayName,
      p_country_code: create.data.countryCode,
      p_entity_type: create.data.entityType,
      p_currency_code: create.data.currencyCode,
      p_book_name: create.data.bookName,
      p_operation_key: create.data.idempotencyKey,
    });

    if (error) return { status: "error", revision, message: setupError(error.message), requestId: crypto.randomUUID() };
  } catch {
    return { status: "error", revision, message: "The result is unavailable. Retry the same operation or reload workspace setup.", requestId: crypto.randomUUID() };
  }

  redirect("/onboarding/property");
}
