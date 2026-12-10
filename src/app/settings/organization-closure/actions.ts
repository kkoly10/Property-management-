"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { recordWorkspaceClosureAction, recordWorkspaceIntakeAction } from "@/lib/data/organization-closure";

export async function saveWorkspaceClosureAction(form: FormData) {
  const outcome = await recordWorkspaceClosureAction(form);
  const page = "/settings/organization-closure";
  if (outcome === "mfa") redirect(`/settings/security/mfa?returnTo=${encodeURIComponent(page)}`);
  if (outcome === "saved") revalidatePath(page);
  redirect(outcome === "saved" ? page : `${page}?reviewError=${outcome}`);
}

export async function saveWorkspaceIntakeAction(form: FormData) {
  const outcome = await recordWorkspaceIntakeAction(form);
  const page = "/settings/organization-closure";
  if (outcome === "mfa") redirect(`/settings/security/mfa?returnTo=${encodeURIComponent(page)}`);
  if (outcome === "saved") revalidatePath(page);
  redirect(outcome === "saved" ? page : `${page}?intakeError=${outcome}`);
}
