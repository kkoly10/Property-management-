import { queueRecordId } from "@/lib/data/queue-cursor";
import type { ManagementAgreementOptionsInput } from "@/lib/validation/management-agreement-options";

export const evidencePickerKeys = {
  recorded: { query: "q", after: "documentAfter", version: "versionId" },
  replaced: { query: "replaceQ", after: "replaceAfter", version: "replaceVersionId" },
} as const;
export type EvidencePickerState = {
  query: string; afterId?: string; selectedId?: string; invalidCursor: boolean; invalidSelection: boolean;
};

export function evidencePickerState(search: Record<string, string | string[] | undefined>, action: keyof typeof evidencePickerKeys): EvidencePickerState {
  const keys = evidencePickerKeys[action];
  const query = search[keys.query];
  const after = search[keys.after];
  const version = search[keys.version];
  const afterId = queueRecordId(after) ?? undefined;
  const selectedId = queueRecordId(version) ?? undefined;
  return {
    query: typeof query === "string" ? query.trim().slice(0, 100) : "",
    afterId, selectedId,
    invalidCursor: after !== undefined && !afterId,
    invalidSelection: version !== undefined && !selectedId,
  };
}

export function updateEvidencePickerUrl(input: ManagementAgreementOptionsInput, action: keyof typeof evidencePickerKeys, reviewId?: string) {
  const params = new URL(window.location.href);
  const keys = evidencePickerKeys[action];
  if (action === "replaced" && reviewId) params.searchParams.set("replaceReview", reviewId);
  for (const [key, value] of [[keys.query, input.query], [keys.after, input.afterId], [keys.version, input.selectedId]] as const) {
    if (value) params.searchParams.set(key, value);
    else params.searchParams.delete(key);
  }
  window.history.replaceState(null, "", params);
}
