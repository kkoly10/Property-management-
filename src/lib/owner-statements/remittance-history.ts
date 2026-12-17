export function ownerRemittanceHistoryPath(ownerEntityId: string, propertyId: string, query: {
  receipt?: string;
  after?: string;
} = {}) {
  const params = new URLSearchParams({ propertyId });
  if (query.receipt) params.set("receipt", query.receipt);
  if (query.after) params.set("after", `remittances.${query.after}`);
  return `/app/owner-statements/${encodeURIComponent(ownerEntityId)}/remittances?${params}`;
}
