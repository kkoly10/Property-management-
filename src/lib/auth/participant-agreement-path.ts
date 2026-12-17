import type { AuthEntryLocale } from "./entry-locale";

export const participantAgreementsPath = "/documents/agreements";

export function participantAgreementPath(locale: AuthEntryLocale, agreementId?: string) {
  const path = agreementId ? `${participantAgreementsPath}/${agreementId}` : participantAgreementsPath;
  return locale === "es-MX" ? `${path}?lang=es-MX` : path;
}

export function participantAgreementClaimPath(locale: AuthEntryLocale, agreementId?: string) {
  const path = agreementId ? `${participantAgreementsPath}/${agreementId}/claim` : `${participantAgreementsPath}/claim`;
  return locale === "es-MX" ? `${path}?lang=es-MX` : path;
}
