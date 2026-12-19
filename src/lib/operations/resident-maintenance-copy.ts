import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { visitLabels } from "@/lib/operations/work-order-visits";

export const maintenanceCategories = {
  "en-US": {
    plumbing: "Plumbing", electrical: "Electrical", heating_cooling: "Heating or cooling",
    appliance: "Appliance", pest: "Pest", safety: "Safety concern", other: "Other",
  },
  "es-MX": {
    plumbing: "Plomería", electrical: "Electricidad", heating_cooling: "Calefacción o aire acondicionado",
    appliance: "Electrodomésticos", pest: "Plagas", safety: "Riesgo de seguridad", other: "Otro",
  },
} satisfies Record<AuthEntryLocale, Record<string, string>>;

export const maintenanceStatuses: Record<AuthEntryLocale, Record<string, string>> = {
  "en-US": {
    submitted: "Submitted", reviewed: "Reviewed", scheduled: "Scheduled", being_repaired: "Being repaired",
    waiting_for_confirmation: "Waiting for confirmation", completed: "Completed", closed: "Closed", canceled: "Canceled",
  },
  "es-MX": {
    submitted: "Enviada", reviewed: "Revisada", scheduled: "Programada", being_repaired: "En reparación",
    waiting_for_confirmation: "En espera de confirmación", completed: "Completada", closed: "Cerrada", canceled: "Cancelada",
  },
};

export function maintenanceCategoryLabel(category: string, locale: AuthEntryLocale) {
  const labels: Record<string, string> = maintenanceCategories[locale];
  const plain = category.replaceAll("_", " ");
  return labels[category] ?? plain;
}

export const maintenanceCopy = {
  "en-US": {
    title: "Maintenance requests",
    requests: "Requests",
    report: "Report an issue",
    reportDescription: "Tell the property team what is happening, add photos if useful, and share when they can visit.",
    introduction: "Report an issue and follow its resident-visible progress from submission through completion.",
    openSummary: (count: number) => `${count} open request${count === 1 ? "" : "s"}. Follow progress or tell the property team about something new.`,
    preview: "Maintenance preview",
    listPreview: "This sample shows how requests will appear when Supabase is connected.",
    formPreview: "This sample shows the intake experience until Supabase is connected.",
    unavailableList: "Requests unavailable",
    unavailableForm: "Maintenance unavailable",
    unavailableDetail: "Request unavailable",
    tryAgain: "Refresh and try again.",
    requestReference: "Request",
    firstPage: "first page",
    tryFromFirstPage: "Try again from the",
    open: "Open",
    history: "History",
    register: "Your maintenance requests",
    unit: "Unit",
    photoCount: (count: number) => `${count} photo${count === 1 ? "" : "s"}`,
    noHistory: "No completed or canceled requests",
    noOpen: "No open maintenance requests",
    issueDetails: "Issue details",
    draft: "Your text draft stays on this device while you work. Photos upload only when you submit.",
    scheduledVisit: "Scheduled visit",
    completionNote: "Note from your property team",
    assignedStaff: { technician: "Your technician", coordinator: "Handling your request" },
    staffRole: { technician: "Maintenance technician", coordinator: "Maintenance team" },
    staffPhotoAlt: (name: string | null) => name ? `Photo of ${name}` : "Photo of your maintenance contact",
    staffVerify: "If someone you don't recognize comes about this repair, message your property team before letting them in.",
    visitUpdate: "Visit update",
    latestVisit: "Latest recorded visit update",
    visitLabels,
    replacement: "Recorded replacement window",
    visitRange: " to ",
    reportDetails: "What you reported",
    submitted: "submitted",
    photos: "Photos",
    attached: () => "attached",
    access: "Access instructions",
    none: "None recorded",
    preferred: "Preferred visits",
    noPreferred: "No preferred window recorded",
    triageTitle: "Your property team controls the official triage priority",
    triageDescription: "Status updates appear here without exposing private vendor details, internal notes, or cost information.",
  },
  "es-MX": {
    title: "Solicitudes de mantenimiento",
    requests: "Solicitudes",
    report: "Reportar un problema",
    reportDescription: "Cuéntale al equipo de la propiedad qué sucede, agrega fotos si te sirven e indica cuándo pueden hacer una visita.",
    introduction: "Reporta un problema y consulta el avance de tu solicitud desde el envío hasta que se complete.",
    openSummary: (count: number) => count === 1
      ? "1 solicitud abierta. Consulta su avance o reporta otro problema al equipo de la propiedad."
      : `${count} solicitudes abiertas. Consulta su avance o reporta otro problema al equipo de la propiedad.`,
    preview: "Vista previa de mantenimiento",
    listPreview: "Este ejemplo muestra cómo aparecerán las solicitudes cuando Supabase esté conectado.",
    formPreview: "Este ejemplo muestra cómo se presentan las solicitudes cuando Supabase esté conectado.",
    unavailableList: "Solicitudes no disponibles",
    unavailableForm: "Mantenimiento no disponible",
    unavailableDetail: "Solicitud no disponible",
    tryAgain: "Actualiza la página e inténtalo de nuevo.",
    requestReference: "Solicitud",
    firstPage: "primera página",
    tryFromFirstPage: "Inténtalo de nuevo desde la",
    open: "Abiertas",
    history: "Historial",
    register: "Tus solicitudes de mantenimiento",
    unit: "Unidad",
    photoCount: (count: number) => `${count} foto${count === 1 ? "" : "s"}`,
    noHistory: "No hay solicitudes completadas ni canceladas",
    noOpen: "No hay solicitudes de mantenimiento abiertas",
    issueDetails: "Detalles del problema",
    draft: "El borrador de texto se queda en este dispositivo mientras trabajas. Las fotos solo se suben al enviar la solicitud.",
    scheduledVisit: "Visita programada",
    completionNote: "Nota de tu administrador",
    assignedStaff: { technician: "Tu técnico", coordinator: "Quién atiende tu solicitud" },
    staffRole: { technician: "Técnico de mantenimiento", coordinator: "Equipo de mantenimiento" },
    staffPhotoAlt: (name: string | null) => name ? `Foto de ${name}` : "Foto de tu contacto de mantenimiento",
    staffVerify: "Si llega alguien que no reconoces por esta reparación, escribe a tu administrador antes de dejarle entrar.",
    visitUpdate: "Actualización de la visita",
    latestVisit: "Última actualización registrada de la visita",
    visitLabels: {
      no_show: "No se realizó la visita del proveedor", reschedule: "Visita reprogramada",
      parts_delay: "En espera de refacciones", resume_after_parts: "Se reanudó la reparación",
    },
    replacement: "Nuevo horario registrado",
    visitRange: " a ",
    reportDetails: "Lo que reportaste",
    submitted: "enviada el",
    photos: "Fotos",
    attached: (count: number) => count === 1 ? "adjunta" : "adjuntas",
    access: "Instrucciones de acceso",
    none: "Sin registro",
    preferred: "Horarios de visita preferidos",
    noPreferred: "No hay un horario preferido registrado",
    triageTitle: "El equipo de la propiedad determina la prioridad oficial",
    triageDescription: "Aquí puedes consultar las actualizaciones. Los detalles privados de proveedores, las notas internas y los costos son de uso interno.",
  },
};
