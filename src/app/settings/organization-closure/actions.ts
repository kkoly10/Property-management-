"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionReceiptResult } from "@/components/crecy/action-receipt-feedback";
import { workspaceClosureSettingsPath as page } from "@/lib/validation/workspace-archive-filename";
import { recordWorkspaceClosureAction, recordWorkspaceIntakeAction } from "@/lib/data/organization-closure";

export async function saveWorkspaceClosureAction(form: FormData) {
  const outcome = await recordWorkspaceClosureAction(form);
  if (outcome === "mfa") redirect(`/settings/security/mfa?returnTo=${encodeURIComponent(page)}`);
  if (outcome === "saved") revalidatePath(page);
  redirect(outcome === "saved" ? page : `${page}?reviewError=${outcome}`);
}

const intakeRejections = {
  blocked: "Occupancy, rent schedules or signing responsibilities changed. Review the current counts and try again.",
  changed: "The workspace, account or review changed. Check the current intake status and try again.",
  forbidden: "Workspace ownership is required to change intake.",
  invalid: "Confirm the workspace intake change and try again.",
  unavailable: "The intake action could not be recorded. Refresh the page and check your access.",
};

export async function saveWorkspaceIntakeAction(form: FormData): Promise<ActionReceiptResult> {
  const outcome = await recordWorkspaceIntakeAction(form);
  if (typeof outcome !== "string") {
    revalidatePath(page);
    return { status: "confirmed", operationKey: outcome.operationId };
  }
  if (outcome === "unconfirmed") return { status: "uncertain" };
  if (outcome === "mfa") return {
    status: "rejected", error: "Verify with your authenticator before changing intake.",
    recoveryHref: `/settings/security/mfa?returnTo=${encodeURIComponent(page)}`,
  };
  return { status: "rejected", error: intakeRejections[outcome] };
}
