/**
 * Link to Documents with the upload form preset for one file, plus the way back once it is scanned.
 * The Documents page accepts only the types it lists as shortcuts and only an /app/ return path.
 */
export function documentUploadHref(documentType: "rental_agreement_source" | "signed_lease" | "payment_evidence",
  options: { propertyId?: string | null; returnTo?: string | null } = {}) {
  const params = new URLSearchParams({ upload: documentType });
  if (options.propertyId) params.set("propertyId", options.propertyId);
  if (options.returnTo) params.set("returnTo", options.returnTo);
  return `/app/documents?${params.toString()}#upload`;
}
