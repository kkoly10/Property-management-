import type { AuthEntryLocale } from "./entry-locale";

export function relationshipInvitationPath(token: string | null, locale: AuthEntryLocale) {
  const search = new URLSearchParams();
  if (token) search.set("token", token);
  if (locale === "es-MX") search.set("lang", locale);
  return search.size ? `/invitations/accept?${search}` : "/invitations/accept";
}
