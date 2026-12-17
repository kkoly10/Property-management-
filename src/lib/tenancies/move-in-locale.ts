import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";

export function physicalHandoverPath(tenancyId: string, locale: AuthEntryLocale) {
  return `/app/tenancies/${tenancyId}/move-in${locale === "es-MX" ? "?lang=es-MX" : ""}#physical-handover`;
}

export const moveInCopy = {
  "en-US": {
    title: "Move-in handover",
    open: "Review move-in handover",
    workspace: "Open the tenancy workspace to plan keys and condition handover.",
    unavailable: "The move-in record could not be loaded.",
    tenancy: "Tenancy record",
    start: "Recorded tenancy start date",
    windowEnded: "Scheduled start window ended",
    window: (end: string) => `The recorded end date was ${end}. The scheduler starts eligible tenancies through their recorded end date.`,
    physical: "Physical handover",
    appointment: "Appointment",
    actual: "Actual handover",
    keys: "Keys or access devices transferred",
    eligible: "The scheduler can start this tenancy while it is eligible and within its recorded dates.",
    session: "The signed-in account could not be verified. Reopen this handover to continue.",
    state: { unplanned: "No handover recorded", planned: "Handover planned", no_show: "No-show recorded", handed_over: "Handover confirmed" },
    tenancyStatus: { scheduled: "Scheduled", active: "Started", notice_given: "Notice given", move_out_in_progress: "Move-out in progress", closed: "Closed" },
    form: {
      title: "Confirm keys and condition",
      date: "Actual handover date",
      condition: "Condition checklist reference or brief summary",
      secrets: "Keep access codes and other secrets out of this record.",
      confirmDates: "I reviewed the lease and rent schedule. This move-in record keeps the existing dates.",
      saving: "Saving handover…",
      saved: "Move-in record saved.",
      open: "Open saved handover",
      uncertain: "The handover could not be confirmed.",
      recovery: "Check the handover record or retry the same submission. Keep this tab open to retain your submission.",
      rejected: "The latest retry was rejected.",
      checking: "Checking handover…",
      retry: "Retry same handover",
      check: "Check handover record",
    },
  },
  "es-MX": {
    title: "Entrega de llaves",
    open: "Revisa la entrega de llaves",
    workspace: "Abre el espacio de trabajo de la renta para coordinar la entrega de llaves y registrar el estado de la vivienda.",
    unavailable: "No se pudo cargar el registro de entrega.",
    tenancy: "Registro de la renta",
    start: "Fecha de inicio registrada",
    windowEnded: "Terminó el periodo de inicio programado",
    window: (end: string) => `La fecha de fin registrada fue el ${end}. El sistema puede iniciar las rentas que cumplan los requisitos hasta su fecha de fin registrada.`,
    physical: "Entrega física de la vivienda",
    appointment: "Cita",
    actual: "Entrega realizada el",
    keys: "Llaves o dispositivos de acceso entregados",
    eligible: "El sistema puede iniciar esta renta si cumple los requisitos y está dentro de las fechas registradas.",
    session: "No se pudo verificar la cuenta. Vuelve a abrir el registro de entrega para continuar.",
    state: { unplanned: "No se ha registrado la entrega", planned: "Entrega programada", no_show: "Inasistencia registrada", handed_over: "Entrega confirmada" },
    tenancyStatus: { scheduled: "Programada", active: "Iniciada", notice_given: "Aviso registrado", move_out_in_progress: "Salida en curso", closed: "Cerrada" },
    form: {
      title: "Confirma las llaves y el estado de la vivienda",
      date: "Fecha real de entrega",
      condition: "Referencia de la lista de verificación o resumen breve",
      secrets: "No incluyas códigos de acceso ni otros datos secretos en este registro.",
      confirmDates: "Revisé el contrato y el calendario de cobros. Este registro de entrega conserva las fechas existentes.",
      saving: "Guardando la entrega…",
      saved: "Se guardó el registro de entrega.",
      open: "Abre la entrega guardada",
      uncertain: "No se pudo confirmar la entrega.",
      recovery: "Consulta el registro de entrega o reintenta el mismo envío. Mantén abierta esta pestaña para conservarlo.",
      rejected: "Se rechazó el último reintento.",
      checking: "Consultando la entrega…",
      retry: "Reintenta la misma entrega",
      check: "Consulta el registro de entrega",
    },
  },
} as const;

const handoverErrors: Record<string, string> = {
  [mixedHomeInventoryCopy["en-US"]]: mixedHomeInventoryCopy["es-MX"],
  "Check the handover date, key count and condition reference, and confirm the lease and rent dates.":
    "Revisa la fecha de entrega, la cantidad de llaves y la referencia del estado de la vivienda. Confirma las fechas del contrato y del calendario de cobros.",
  "The workspace changed. Reopen the tenancy in its own workspace.":
    "Cambió el espacio de trabajo. Vuelve a abrir la renta en su propio espacio.",
  "The signed-in account could not be verified. Reopen the move-in record with the intended account.":
    "No se pudo verificar la cuenta. Vuelve a abrir el registro de entrega con la cuenta correspondiente.",
  "The move-in record changed. Reload this page before trying again.":
    "Cambió el registro de entrega. Vuelve a cargar la página antes de intentarlo de nuevo.",
  "This form has already been used. Reload the move-in record before trying again.":
    "Este formulario ya se usó. Vuelve a cargar el registro de entrega antes de intentarlo de nuevo.",
  "Choose a date within the recorded lease. Actual events must be today or earlier.":
    "Elige una fecha dentro del contrato registrado. La fecha de entrega debe ser hoy o anterior.",
  "This action is unavailable for the current tenancy status. Reload to check the latest record.":
    "El estado actual de la renta impide registrar la entrega. Vuelve a cargar el registro para revisar su estado.",
  "Another household still has possession or returned it on this date.":
    "Otro hogar aún tiene la posesión de la vivienda o la devolvió en esta fecha.",
};

export function moveInHandoverError(message: string, locale: AuthEntryLocale) {
  if (locale === "en-US") return message;
  return Object.hasOwn(handoverErrors, message) ? handoverErrors[message]
    : "No se pudo guardar la entrega. Verifica tu acceso antes de intentarlo de nuevo.";
}
