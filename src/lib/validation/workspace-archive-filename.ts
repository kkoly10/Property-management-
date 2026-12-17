import { z } from "zod";

const filename = /^crecy-portfolio-([0-9a-f-]{36})\.zip$/i;
export const workspaceClosureSettingsPath = "/settings/organization-closure";

export function portfolioArchiveFilename(exportId: string) {
  return `crecy-portfolio-${exportId}.zip`;
}

export function archiveReviewHref(exportId?: string | null, error?: string) {
  const search = new URLSearchParams();
  if (exportId !== undefined) search.set("archiveFilename", exportId ? portfolioArchiveFilename(exportId) : "");
  if (error) search.set("archiveError", error);
  const query = search.toString();
  return `${workspaceClosureSettingsPath}${query ? `?${query}` : ""}#archive-review`;
}

export function exportIdFromArchiveFilename(value: unknown) {
  if (typeof value !== "string") return null;
  const parsed = z.uuid().safeParse(filename.exec(value.trim())?.[1]);
  return parsed.success ? parsed.data.toLowerCase() : null;
}
