export const standaloneAgreementRosterMaxLength = 2200;

export function normalizeStandaloneAgreementRoster(value: unknown): string[] {
  if (typeof value !== "string" || value.length > standaloneAgreementRosterMaxLength) return [];
  return value.split(/[\n,]+/).map((email) => email.trim().toLowerCase()).filter(Boolean);
}
