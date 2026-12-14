import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";

export const recipientAnnouncementPaths = { resident: "/home/announcements", owner: "/owner/announcements" } as const;
export type RecipientAnnouncementSurface = keyof typeof recipientAnnouncementPaths;

export function recipientAnnouncementHref(surface: RecipientAnnouncementSurface, locale: AuthEntryLocale, deliveryId?: string) {
  const path = recipientAnnouncementPaths[surface];
  return portalHref(deliveryId ? `${path}/${deliveryId}` : path, locale);
}

export const recipientAnnouncementCopy = {
  "en-US": {
    title: "Announcements",
    history: "View announcement history",
    description: "Read announcements delivered to you by your property team.",
    overview: "Back to overview",
    back: "Back to announcements",
    management: "Property management",
    total: (total: number) => `${new Intl.NumberFormat("en-US").format(total)} ${total === 1 ? "announcement" : "announcements"}`,
    preview: "Announcement preview",
    previewDescription: "This sample shows your announcement history when Supabase is connected.",
    empty: "No announcements have been delivered to you.",
    unavailable: "Announcements unavailable",
    detailUnavailable: "Announcement unavailable",
    retry: "Refresh and try again.",
    request: (requestId: string) => `Request ${requestId}.`,
    pageUnavailable: "Announcement page unavailable",
    firstPage: "Return to the first page",
  },
  "es-MX": {
    title: "Avisos",
    history: "Ver historial de avisos",
    description: "Lee los avisos que te envió la administración de tu propiedad.",
    overview: "Volver al resumen",
    back: "Volver a los avisos",
    management: "Administración de la propiedad",
    total: (total: number) => `${new Intl.NumberFormat("es-MX").format(total)} ${total === 1 ? "aviso" : "avisos"}`,
    preview: "Vista previa de avisos",
    previewDescription: "Este ejemplo muestra cómo se verá tu historial de avisos al conectar Supabase.",
    empty: "Todavía no has recibido avisos.",
    unavailable: "Los avisos no están disponibles",
    detailUnavailable: "El aviso no está disponible",
    retry: "Recarga la página y vuelve a intentarlo.",
    request: (requestId: string) => `Solicitud ${requestId}.`,
    pageUnavailable: "Esta página de avisos no está disponible",
    firstPage: "Volver a la primera página",
  },
};
