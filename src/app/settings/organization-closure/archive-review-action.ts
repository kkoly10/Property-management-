"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { recordWorkspaceArchiveReview } from "@/lib/data/workspace-archive-review";
import { archiveReviewHref, exportIdFromArchiveFilename, workspaceClosureSettingsPath as page } from "@/lib/validation/workspace-archive-filename";

export async function saveWorkspaceArchiveReviewAction(_previous: { retry: boolean }, form: FormData) {
  const outcome = await recordWorkspaceArchiveReview(form);
  if (outcome === "unavailable") return { retry: true };
  if (outcome === "saved") {
    revalidatePath(page);
    redirect(page);
  }
  const exportId = exportIdFromArchiveFilename(form.get("archiveFilename")) ?? undefined;
  if (outcome === "mfa") redirect(`/settings/security/mfa?returnTo=${encodeURIComponent(exportId ? archiveReviewHref(exportId) : page)}`);
  redirect(archiveReviewHref(exportId, outcome));
}
