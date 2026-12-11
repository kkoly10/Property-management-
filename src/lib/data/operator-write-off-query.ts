import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";

const view = "write-offs";

export type WriteOffQuery = { writeOffTenancy?: string | string[]; writeOffAfter?: string | string[] };

export function writeOffSelection(query: WriteOffQuery) {
  const tenancyId = queueRecordId(query.writeOffTenancy);
  const afterId = queueCursorId(query.writeOffAfter, view);
  const invalid = (query.writeOffTenancy !== undefined && !tenancyId)
    || (query.writeOffAfter !== undefined && !afterId) || Boolean(tenancyId && afterId);
  return { tenancyId, afterId, invalid };
}

export function writeOffSearch({ tenancyId, afterId }: { tenancyId?: string | null; afterId?: string | null }) {
  const search = new URLSearchParams();
  if (tenancyId) search.set("writeOffTenancy", tenancyId);
  if (afterId) search.set("writeOffAfter", `${view}.${afterId}`);
  return search;
}
