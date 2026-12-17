import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export const CLAIMED_ORGANIZATION_COPY = {
  "en-US": {
    continue: "Continue to the created workspace",
    unavailable: "The created workspace is unavailable",
  },
  "es-MX": {
    continue: "Continúa al espacio de trabajo creado",
    unavailable: "El espacio de trabajo creado no está disponible",
  },
} satisfies Record<AuthEntryLocale, { continue: string; unavailable: string }>;

export function claimedWorkspacePath(locale: AuthEntryLocale) {
  return locale === "es-MX" ? "/app?lang=es-MX" : "/app";
}
