"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const inputSchema = z.object({
  organizationId: z.uuid(), importJobId: z.uuid(), revision: z.string().regex(/^[0-9a-f]{64}$/),
  operationKey: z.uuid(), confirmed: z.literal("on"),
});
const receiptSchema = z.object({ importJobId: z.uuid(), status: z.literal("canceled"), canceledAt: z.iso.datetime({ offset: true }) });
const errors: Record<string, string> = {
  MFA_REQUIRED: "Verify with your authenticator, then reopen this import.",
  WORKSPACE_OWNER_REQUIRED: "The selected workspace owner must cancel this import.",
  IMPORT_CANCELLATION_UNAVAILABLE: "This import is already resolved or committing. Reload its current status.",
  IMPORT_CANCELLATION_ASSISTED: "Open the assisted implementation review to cancel this staged import.",
  IMPORT_CANCELLATION_REVISION_CHANGED: "This import changed. Reload and review it before canceling.",
  IDEMPOTENCY_CONFLICT: "This form was used for another request. Reload the import first.",
};

export async function cancelImportAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const parsed = inputSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { status: "error", message: "Confirm that you want to cancel this import." };
  const input = parsed.data;
  if (await getActiveOrganizationId() !== input.organizationId) {
    return { status: "error", message: "The selected workspace changed. Reopen the import in its original workspace." };
  }
  const { data, error } = await (await createClient()).rpc("cancel_import_job", {
    p_organization_id: input.organizationId, p_import_job_id: input.importJobId, p_expected_revision: input.revision,
    p_confirmed: true, p_operation_key: input.operationKey,
  });
  if (error) return { status: "error", message: errors[error.message] ?? "The cancellation could not be confirmed. Retry the same form." };
  const receipt = receiptSchema.safeParse(data);
  if (!receipt.success || receipt.data.importJobId !== input.importJobId) {
    return { status: "error", message: "The cancellation could not be confirmed. Retry the same form." };
  }

  const path = `/app/imports/${input.importJobId}`;
  revalidatePath(path);
  revalidatePath("/app/imports");
  revalidatePath("/settings/organization-closure");
  redirect(path);
}
