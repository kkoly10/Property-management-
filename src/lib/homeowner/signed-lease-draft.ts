import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { HomeownerLeaseDraft } from "@/lib/validation/homeowner-lease";
import type { LeaseDocument } from "@/lib/homeowner/lease-state";

/** A lease signed through Lease signing and filed: the exact PDF version and the renters who signed it. */
export type SignedLease = { versionId: string; renters: { name: string; email: string }[] };

/**
 * Fills a homeowner setup from a signed lease: each renter who signed, responsible for rent, the first as
 * the primary contact, and the signed PDF as the agreement. Activation binds the PDF to the tenancy only
 * when the renters responsible for rent are exactly the signers' addresses, so starting from them is what
 * makes it go through. A signed name splits at its last space; a one-word name leaves the last name to
 * the landlord. Everything else in the draft (dates, rent, balance) is kept.
 */
export function draftFromSignedLease(base: HomeownerLeaseDraft, signed: SignedLease, documents: LeaseDocument[],
  locale: AuthEntryLocale): HomeownerLeaseDraft {
  const members = signed.renters.slice(0, 12).map((renter, index) => {
    const words = renter.name.trim().split(/\s+/);
    const lastName = words.length > 1 ? words.pop()! : "";
    return { firstName: words.join(" ").slice(0, 100), lastName: lastName.slice(0, 100), email: renter.email.slice(0, 254),
      phoneE164: "", primaryContact: index === 0, financiallyResponsible: true };
  });
  if (!members.length) return base;
  const lastNames = new Set(members.map((member) => member.lastName));
  const shared = lastNames.size === 1 ? members[0].lastName : "";
  const householdName = shared ? (locale === "es-MX" ? `Hogar ${shared}` : `${shared} household`)
    : signed.renters.map((renter) => renter.name.trim()).join(locale === "es-MX" ? " y " : " & ");
  const pdfAvailable = documents.some((document) => document.versionId === signed.versionId);
  return { ...base, householdName: householdName.slice(0, 160), members,
    ...(pdfAvailable ? { documentVersionId: signed.versionId, upload: null } : {}) };
}
