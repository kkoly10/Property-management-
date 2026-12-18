import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export const receiptHistoryPath = "/home/receipts";

export function receiptLanguageHref(path: string, locale: AuthEntryLocale, query?: Record<string, string>) {
  const search = new URLSearchParams(query);
  if (locale === "es-MX") search.set("lang", locale);
  return search.size ? `${path}?${search}` : path;
}

const english = {
  history: "Receipt history",
  historyDescription: "Open receipts for payments that have been posted.",
  backHome: "Back to home",
  historyUnavailable: "Receipt page unavailable",
  firstPageRecovery: "Start from the first page",
  receiptsUnavailable: "Receipts unavailable",
  retryLead: "Check your connection and",
  tryAgain: "try again",
  preview: "Receipt preview",
  previewDetail: "Your own receipts appear after you connect to your resident account.",
  list: "Payment receipts",
  dateUnavailable: "Received date unavailable",
  noMore: "No receipts on this page",
  empty: "No posted receipts yet",
  pages: "Queue pages",
  firstPage: "First page",
  nextPage: "Next page",
  receiptUnavailable: "Receipt unavailable",
  receiptUnavailableDetail: "We couldn’t find this receipt, or it isn’t linked to your account.",
  request: (id: string) => `Request ${id}.`,
  back: "Back",
  receiptHeading: "Payment receipt",
  amount: "Amount received",
  receipt: "Receipt",
  resident: "Resident",
  home: "Home",
  externalReference: "External reference",
  notProvided: "Not provided",
  currentAllocations: "Current allocations",
  due: (date: string) => `Due ${date}`,
  unapplied: "Unapplied payment",
  postedAdjustments: "Posted payment adjustments",
  effective: "Effective",
  systemGenerated: "System-generated record",
  generated: (date: string) => `Generated ${date}. The original amount received remains on record. Current allocations reflect later ledger activity.`,
  adjustments: {
    refund: "Refund",
    bank_return: "Bank return",
    bank_return_recovery: "Bank return recovered",
    manual_payment_return: "Recorded external return",
    manual_payment_reversal: "Manual payment reversed",
  },
};

export const receiptCopy: Record<AuthEntryLocale, typeof english> = {
  "en-US": english,
  "es-MX": {
    history: "Historial de recibos",
    historyDescription: "Consulta los recibos de los pagos ya registrados.",
    backHome: "Volver al inicio",
    historyUnavailable: "Página de recibos no disponible",
    firstPageRecovery: "Volver a la primera página",
    receiptsUnavailable: "Recibos no disponibles",
    retryLead: "Revisa tu conexión e",
    tryAgain: "inténtalo de nuevo",
    preview: "Vista previa de recibos",
    previewDetail: "Tus recibos aparecerán cuando te conectes a tu cuenta de residente.",
    list: "Recibos de pago",
    dateUnavailable: "Fecha de recepción no disponible",
    noMore: "No hay recibos en esta página",
    empty: "Todavía no hay recibos de pagos registrados",
    pages: "Páginas de recibos",
    firstPage: "Primera página",
    nextPage: "Siguiente página",
    receiptUnavailable: "Recibo no disponible",
    receiptUnavailableDetail: "No encontramos este recibo o no está vinculado a tu cuenta.",
    request: (id) => `Referencia de la solicitud ${id}.`,
    back: "Volver",
    receiptHeading: "Recibo de pago",
    amount: "Importe recibido",
    receipt: "Recibo",
    resident: "Residente",
    home: "Vivienda",
    externalReference: "Referencia externa",
    notProvided: "No se proporcionó",
    currentAllocations: "Aplicación actual del pago",
    due: (date) => `Vence el ${date}`,
    unapplied: "Importe sin aplicar",
    postedAdjustments: "Ajustes de pago registrados",
    effective: "Fecha efectiva",
    systemGenerated: "Registro generado por el sistema",
    generated: (date) => `Generado el ${date}. El importe original recibido se conserva en el registro. La aplicación actual del pago refleja los movimientos contables posteriores.`,
    adjustments: {
      refund: "Reembolso",
      bank_return: "Devolución bancaria",
      bank_return_recovery: "Devolución bancaria recuperada",
      manual_payment_return: "Devolución externa registrada",
      manual_payment_reversal: "Pago manual revertido",
    },
  },
};

const englishSources = new Map([
  ["provider", "Online payment"],
  ["cash", "Cash"],
  ["check", "Check"],
  ["external_bank_transfer", "Bank transfer"],
  ["other_manual", "Other payment"],
]);

const spanishSources = new Map([
  ["provider", "Pago en línea"],
  ["cash", "Efectivo"],
  ["external_bank_transfer", "Transferencia bancaria externa"],
  ["check", "Cheque"],
  ["other_manual", "Otro pago manual"],
]);

export function receiptSource(locale: AuthEntryLocale, source: string) {
  return (locale === "es-MX" ? spanishSources : englishSources).get(source) ?? source.replaceAll("_", " ");
}
