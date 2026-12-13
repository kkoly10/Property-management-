import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export const ownerStatementsPath = "/owner/statements";

export function ownerStatementHref(locale: AuthEntryLocale, snapshotId?: string) {
  const path = snapshotId ? `${ownerStatementsPath}/${snapshotId}` : ownerStatementsPath;
  return locale === "es-MX" ? `${path}?lang=es-MX` : path;
}
