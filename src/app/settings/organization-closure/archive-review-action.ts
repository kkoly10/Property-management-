"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { recordWorkspaceArchiveReview } from "@/lib/data/workspace-archive-review";

export async function saveWorkspaceArchiveReviewAction(form: FormData) {
  const outcome = await recordWorkspaceArchiveReview(form);
  const page = "/settings/organization-closure";
  if (outcome === "mfa") redirect(`/settings/security/mfa?returnTo=${encodeURIComponent(page)}`);
  if (outcome === "saved") revalidatePath(page);
  redirect(outcome === "saved" ? page : `${page}?archiveError=${outcome}#archive-review`);
}
