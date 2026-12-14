import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

const english = {
  chromeTitle: "Ownership records", chromeDescription: "Delivered documents, signatures, and certificates",
  overview: "Owner overview", context: "Ownership document register", title: "Documents delivered to you",
  description: "Review the exact versions shared with your ownership, acknowledge receipt, and retain signature certificates as durable evidence.",
  count: (total: number) => `${total} delivery record${total === 1 ? "" : "s"}`,
  preview: "Documents preview", previewDetail: "This sample shows delivered documents until Supabase is connected.",
  unavailable: "Documents unavailable", refresh: "Refresh and try again.", request: (id: string) => `Request ${id}.`,
  register: "Owner document register", document: "Document", delivery: "Delivery", record: "Record state", actions: "Actions",
  version: (number: number) => `Version ${number}`, deliveryPending: "Delivery pending", signed: "Signed",
  acknowledged: "Acknowledged", signatureRequested: "Signature requested", signingUnavailable: "Signing unavailable",
  awaitingResponse: "Awaiting response", download: "Download", certificate: "Certificate", sign: "Review & sign",
  empty: "No documents delivered", emptyDetail: "Documents your operator delivers to your exact owner relationship will appear in this register.",
};

export const ownerDocumentCopy: Record<AuthEntryLocale, typeof english> = {
  "en-US": english,
  "es-MX": {
    chromeTitle: "Registros del propietario", chromeDescription: "Documentos entregados, firmas y certificados",
    overview: "Resumen del propietario", context: "Registro de documentos del propietario", title: "Documentos que te entregaron",
    description: "Consulta las versiones que te compartieron, confirma la recepción y conserva los certificados de firma.",
    count: (total) => `${total} ${total === 1 ? "registro de entrega" : "registros de entrega"}`,
    preview: "Vista previa de documentos", previewDetail: "Este ejemplo muestra documentos entregados mientras Supabase no esté conectado.",
    unavailable: "Los documentos no están disponibles", refresh: "Actualiza la página e inténtalo de nuevo.",
    request: (id) => `Referencia de la solicitud ${id}.`,
    register: "Registro de documentos del propietario", document: "Documento", delivery: "Entrega", record: "Estado del registro", actions: "Acciones",
    version: (number) => `Versión ${number}`, deliveryPending: "Entrega pendiente", signed: "Firmado",
    acknowledged: "Acuse registrado", signatureRequested: "Firma solicitada", signingUnavailable: "Firma no disponible",
    awaitingResponse: "En espera de respuesta", download: "Descargar documento original", certificate: "Ver certificado en inglés",
    sign: "Revisar y firmar en inglés", empty: "No hay documentos entregados",
    emptyDetail: "Aquí aparecerán los documentos que tu administrador entregue a tu cuenta de propietario.",
  },
};

const spanishDeliveryValues = new Map([
  ["queued", "En cola"], ["sent", "Enviado"], ["delivered", "Entregado"], ["failed", "Fallido"], ["revoked", "Revocado"],
  ["lease", "Contrato de arrendamiento"], ["signed_lease", "Contrato de arrendamiento firmado"], ["policy", "Política"],
  ["general", "General"], ["inspection", "Inspección"], ["owner_statement", "Estado de cuenta del propietario"],
]);

export function ownerDeliveryLabel(value: string, locale: AuthEntryLocale) {
  return (locale === "es-MX" ? spanishDeliveryValues.get(value) : undefined)
    ?? value.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}
