import { authEntryLocale, authEntryQueryLocale } from "./entry-locale";

export const SESSION_SETTINGS_PATH = "/settings/security/sessions";

export function securitySettingsLocale(requested: unknown, safeReturnTo: string) {
  if (requested !== undefined) return authEntryLocale(requested);
  return authEntryQueryLocale(new URL(safeReturnTo, "https://crecy.invalid").searchParams);
}
