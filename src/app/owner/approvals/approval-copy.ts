import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

const english = {
  chromeTitle: "Owner decisions",
  listChrome: "Work-order approvals and decisions",
  detailChrome: "Work-order scope, evidence, and approvals",
  approvals: "Approvals",
  pending: "Pending",
  history: "History",
  pendingCount: (count: number) => `${count} pending approval${count === 1 ? "" : "s"}`,
  listDescription: "Work-order approval requests and decisions",
  register: "Owner approvals",
  preview: "Approval preview",
  listPreview: "Decision controls require a connected owner account.",
  detailPreview: "The sample decision controls are disabled until Supabase is connected.",
  listUnavailable: "Approvals unavailable",
  pageUnavailable: "Approval page unavailable",
  restartPage: "Return to the first page",
  detailUnavailable: "Approval unavailable",
  refresh: "Refresh and try again.",
  request: (id?: string) => id ? `Request ${id}.` : "",
  tryAgain: "Try again from the",
  firstPage: "first page",
  noPending: "No pending approvals",
  noHistory: "No approval history",
  unit: "Unit",
  detailTitle: "Work-order decision dossier",
  detailDescription: "Review the exact requested scope, financial exposure, and available evidence before recording an owner decision.",
  scope: "Requested scope",
  facts: "Approval facts",
  amount: "Requested amount",
  noAmount: "No amount supplied",
  evidence: "Evidence on record",
  files: (count: number) => `${count} ${count === 1 ? "file" : "files"}`,
  evidenceAsk: "These files aren’t shown in the owner portal. Ask your property team if you want copies.",
  evidenceFiles: "Evidence files",
  residentPhoto: (n: number) => `Photo from the resident ${n}`,
  open: "Open",
  newTab: "(opens in a new tab)",
  uploaded: (date: string) => `Uploaded ${date}`,
  checking: "Still being checked for viruses",
  fileUnavailable: "Not available. Ask your property team for a copy.",
  previewFile: "Opens in a connected owner account",
  workOrderState: "Work-order state",
  review: "Review and decide",
  viewRecord: "View decision record",
  chronology: "Request chronology",
  requested: "Decision requested",
  recorded: "Decision recorded",
  awaiting: "Awaiting owner decision",
  noDecision: "No decision has been recorded.",
  recordDecision: "Record your decision",
  record: "Decision record",
  authority: "This action is limited to a user related to this exact owner entity. Rejection requires a comment.",
  final: (status: string) => `This request is ${status}. The recorded result is final on this request.`,
  noFurther: "No further decision can be recorded for this request.",
  result: (decision: string, status: string) => `This request is ${decision}. The work order approval status is ${status}.`,
  failed: "Decision not recorded",
  unconfirmed: "The decision could not be confirmed.",
  unconfirmedDetail: "Check the request or retry the same decision to recover its result.",
  checkDecision: "Check the approval request",
  retryDecision: "Retry same decision",
  verifySession: "Sign in again and reopen this approval to record a decision.",
  accountChanged: "Sign in with the original owner account to retry this decision.",
  comment: "Comment",
  commentHint: "Optional for approval; required for rejection.",
  approve: "Approve",
  reject: "Reject",
  confirmApproveTitle: "Approve this work?",
  confirmRejectTitle: "Reject this work?",
  confirmDetail: "This records your decision for your property team. Check the amount and your comment first.",
  confirmApprove: "Yes, approve",
  confirmReject: "Yes, reject",
  goBack: "Go back",
};

export const ownerApprovalCopy: Record<AuthEntryLocale, typeof english> = {
  "en-US": english,
  "es-MX": {
    chromeTitle: "Decisiones del propietario",
    listChrome: "Aprobaciones y decisiones sobre órdenes de trabajo",
    detailChrome: "Alcance, evidencia y aprobaciones de la orden de trabajo",
    approvals: "Aprobaciones",
    pending: "Pendientes",
    history: "Historial",
    pendingCount: (count) => `${count} ${count === 1 ? "aprobación pendiente" : "aprobaciones pendientes"}`,
    listDescription: "Solicitudes de aprobación y decisiones sobre órdenes de trabajo",
    register: "Aprobaciones del propietario",
    preview: "Vista previa de aprobaciones",
    listPreview: "Para registrar una decisión, conecta tu cuenta de propietario.",
    detailPreview: "Podrás registrar una decisión cuando se conecte Supabase.",
    listUnavailable: "No se pudieron cargar las aprobaciones",
    pageUnavailable: "Esta página de aprobaciones no está disponible",
    restartPage: "Volver a la primera página",
    detailUnavailable: "Aprobación no disponible",
    refresh: "Actualiza la página e inténtalo de nuevo.",
    request: (id) => id ? `Referencia de la solicitud ${id}.` : "",
    tryAgain: "Inténtalo de nuevo desde la",
    firstPage: "primera página",
    noPending: "No hay aprobaciones pendientes",
    noHistory: "No hay historial de aprobaciones",
    unit: "Unidad",
    detailTitle: "Decisión sobre la orden de trabajo",
    detailDescription: "Revisa el alcance, el importe solicitado y la evidencia disponible antes de registrar una decisión.",
    scope: "Alcance solicitado",
    facts: "Datos de la aprobación",
    amount: "Importe solicitado",
    noAmount: "No se indicó un importe",
    evidence: "Evidencia registrada",
    files: (count) => `${count} ${count === 1 ? "archivo" : "archivos"}`,
    evidenceAsk: "Estos archivos no se muestran en el portal de propietarios. Pide copias al equipo de tu propiedad si las necesitas.",
    evidenceFiles: "Archivos de evidencia",
    residentPhoto: (n) => `Foto del residente ${n}`,
    open: "Abrir",
    newTab: "(se abre en una pestaña nueva)",
    uploaded: (date) => `Subido el ${date}`,
    checking: "Todavía se está revisando para detectar virus",
    fileUnavailable: "No disponible. Pide una copia al equipo de tu propiedad.",
    previewFile: "Se abre con una cuenta de propietario conectada",
    workOrderState: "Estado de la orden de trabajo",
    review: "Revisar y decidir",
    viewRecord: "Ver la decisión registrada",
    chronology: "Historial de la solicitud",
    requested: "Se solicitó una decisión",
    recorded: "Decisión registrada",
    awaiting: "En espera de la decisión del propietario",
    noDecision: "Aún no hay una decisión registrada.",
    recordDecision: "Registra tu decisión",
    record: "Decisión registrada",
    authority: "Solo una persona vinculada a este propietario puede responder. Escribe un comentario para rechazar la solicitud.",
    final: (status) => `Estado de la solicitud: ${status}. La decisión registrada es definitiva para esta solicitud.`,
    noFurther: "No se puede registrar otra decisión para esta solicitud.",
    result: (decision, status) => `Estado de la solicitud: ${decision}. Aprobación de la orden de trabajo: ${status}.`,
    failed: "Revisa el estado de la decisión",
    unconfirmed: "No pudimos confirmar la decisión.",
    unconfirmedDetail: "Consulta la solicitud o reintenta la misma decisión para recuperar el resultado.",
    checkDecision: "Consultar la solicitud de aprobación",
    retryDecision: "Reintentar la misma decisión",
    verifySession: "Vuelve a iniciar sesión y abre esta solicitud para registrar una decisión.",
    accountChanged: "Inicia sesión con la cuenta de propietario original para volver a intentar esta decisión.",
    comment: "Comentario",
    commentHint: "Opcional para aprobar. Obligatorio para rechazar.",
    approve: "Aprobar",
    reject: "Rechazar",
    confirmApproveTitle: "¿Aprobar este trabajo?",
    confirmRejectTitle: "¿Rechazar este trabajo?",
    confirmDetail: "Esto registra tu decisión para el equipo de tu propiedad. Revisa antes el importe y tu comentario.",
    confirmApprove: "Sí, aprobar",
    confirmReject: "Sí, rechazar",
    goBack: "Regresar",
  },
};

const spanishStatuses: Record<string, string> = {
  pending: "Pendiente",
  approved: "Aprobada",
  rejected: "Rechazada",
  canceled: "Cancelada",
  expired: "Vencida",
  not_required: "No se requiere",
};
const spanishApprovalTypes: Record<string, string> = {
  work_order_estimate: "Presupuesto de la orden de trabajo",
  work_order_actual_cost: "Costo real de la orden de trabajo",
  other: "Otro",
};
const spanishWorkOrderStates: Record<string, string> = {
  draft: "Borrador",
  assigned: "Asignada",
  accepted: "Aceptada",
  scheduled: "Programada",
  in_progress: "En curso",
  awaiting_approval: "En espera de aprobación",
  completed: "Completada",
  closed: "Cerrada",
  canceled: "Cancelada",
};

const titleCase = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

export function ownerApprovalStatus(status: string, locale: AuthEntryLocale, title = false) {
  if (locale === "es-MX") return spanishStatuses[status] ?? titleCase(status);
  return title ? titleCase(status) : status.replaceAll("_", " ");
}

export function ownerApprovalType(type: string, locale: AuthEntryLocale) {
  return locale === "es-MX" ? spanishApprovalTypes[type] ?? titleCase(type) : titleCase(type);
}

export function ownerApprovalWorkOrderState(status: string, locale: AuthEntryLocale) {
  return locale === "es-MX" ? spanishWorkOrderStates[status] ?? titleCase(status) : titleCase(status);
}

// Plain names for the upload allowlist (src/lib/validation/documents.ts); anything else is just a file.
const evidenceTypes: Record<string, Record<AuthEntryLocale, string>> = {
  "application/pdf": { "en-US": "PDF", "es-MX": "PDF" },
  "image/jpeg": { "en-US": "JPEG image", "es-MX": "Imagen JPEG" },
  "image/png": { "en-US": "PNG image", "es-MX": "Imagen PNG" },
  "text/csv": { "en-US": "CSV file", "es-MX": "Archivo CSV" },
  "application/vnd.ms-excel": { "en-US": "Spreadsheet", "es-MX": "Hoja de cálculo" },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { "en-US": "Spreadsheet", "es-MX": "Hoja de cálculo" },
  "application/msword": { "en-US": "Word document", "es-MX": "Documento de Word" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { "en-US": "Word document", "es-MX": "Documento de Word" },
  "application/zip": { "en-US": "ZIP archive", "es-MX": "Archivo ZIP" },
};

export function ownerEvidenceType(mimeType: string, locale: AuthEntryLocale) {
  return evidenceTypes[mimeType]?.[locale] ?? (locale === "es-MX" ? "Archivo" : "File");
}

export function ownerEvidenceSize(bytes: number, locale: AuthEntryLocale) {
  const megabytes = bytes >= 1024 * 1024;
  return new Intl.NumberFormat(locale, {
    style: "unit", unit: megabytes ? "megabyte" : "kilobyte", unitDisplay: "short", maximumFractionDigits: megabytes ? 1 : 0,
  }).format(megabytes ? bytes / 1024 / 1024 : Math.max(1, Math.round(bytes / 1024)));
}

// The decision endpoint still returns its existing readable error messages.
const spanishDecisionErrors = new Map([
  ["Sign in to respond to this approval.", "Inicia sesión para responder a esta solicitud."],
  ["Sign in with the original owner account to retry this decision.", "Inicia sesión con la cuenta de propietario original para volver a intentar esta decisión."],
  ["This approval is not assigned to your owner entity.", "Esta solicitud no está asignada al propietario que representas."],
  ["Verify your identity with multi-factor authentication before deciding this high-value request.",
    "Verifica tu identidad con la autenticación multifactor antes de responder a esta solicitud de importe elevado."],
  ["That approval request was not found.", "No se encontró esa solicitud de aprobación."],
  ["The property ownership changed. Ask the property team for a current approval request.",
    "Cambió la titularidad de la propiedad. Pide al equipo de administración una solicitud de aprobación vigente."],
  ["This approval request has been closed. Refresh to see the current request.",
    "Esta solicitud de aprobación se cerró. Actualiza la página para ver la solicitud vigente."],
  ["This request changed since you opened it. Refresh to see the recorded decision.",
    "La solicitud cambió desde que la abriste. Actualiza la página para ver la decisión registrada."],
  ["This retry no longer matches the original decision.", "Este reintento no coincide con la decisión original."],
]);

export function ownerApprovalError(message: string, locale: AuthEntryLocale) {
  return locale === "es-MX"
    ? spanishDecisionErrors.get(message) ?? "No pudimos confirmar la decisión. Consulta la solicitud para verificar su estado."
    : message;
}
