import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";

export const receivablePageSize = 25;

export type ReceivableRegisterQuery = {
  balanceProperty?: string | string[];
  balanceAfter?: string | string[];
  balanceTenancy?: string | string[];
};

function balanceCursorPrefix(propertyId: string | null) {
  return `balances.${propertyId ?? "all"}`;
}

export function receivableRegisterInput(query: ReceivableRegisterQuery) {
  const propertyId = queueRecordId(query.balanceProperty);
  const afterId = queueCursorId(query.balanceAfter, balanceCursorPrefix(propertyId));
  const tenancyId = queueRecordId(query.balanceTenancy);
  const invalid = (query.balanceProperty !== undefined && query.balanceProperty !== "" && !propertyId)
    || (query.balanceAfter !== undefined && !afterId) || (query.balanceTenancy !== undefined && !tenancyId)
    || Boolean(afterId && tenancyId);
  return { propertyId, afterId, tenancyId, invalid };
}

export function receivableRegisterSearch({ propertyId, afterId, tenancyId }: {
  propertyId: string | null; afterId?: string | null; tenancyId?: string | null;
}) {
  const search = new URLSearchParams();
  if (propertyId) search.set("balanceProperty", propertyId);
  if (afterId) search.set("balanceAfter", `${balanceCursorPrefix(propertyId)}.${afterId}`);
  if (tenancyId) search.set("balanceTenancy", tenancyId);
  return search;
}
