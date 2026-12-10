export function finalizedStatementHistoryPath(ownerEntityId: string, propertyId: string, bookId: string, after?: string) {
  const query = new URLSearchParams({ propertyId, bookId });
  if (after) query.set("after", `finalized-statements.${after}`);
  return `/app/owner-statements/${encodeURIComponent(ownerEntityId)}/history?${query}`;
}
