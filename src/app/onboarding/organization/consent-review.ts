import type { ConsentBinding } from "@/lib/legal/registry";
import type { LegalDocument } from "@/lib/legal/types";

export type OrganizationConsentReview = {
  version: string;
  documents: Pick<LegalDocument, "code" | "title" | "locale" | "version" | "effectiveDate" | "route" | "state">[];
};

export function organizationConsentReview(binding: ConsentBinding): OrganizationConsentReview {
  return {
    version: binding.version,
    documents: binding.documents.map(({ code, title, locale, version, effectiveDate, route, state }) => ({
      code, title, locale, version, effectiveDate, route, state,
    })),
  };
}
