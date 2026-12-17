import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

const english = {
  title: "Documents",
  description: "Leases and notices shared by your property manager. Signed documents keep their electronic-signature certificate with the delivery record.",
  total: (count: number) => `${count} delivered document${count === 1 ? "" : "s"}`,
  agreements: "Rental agreements to sign",
  preview: "Documents preview",
  previewDescription: "This sample shows delivered documents until Supabase is connected.",
  unavailable: "Documents unavailable",
  retry: "Refresh and try again.",
  request: (id: string) => `Request ${id}.`,
  delivered: "Delivered documents",
  deliveredOn: "delivered",
  signed: "Signed",
  acknowledged: "Acknowledged",
  signatureRequested: "Signature requested",
  signingUnavailable: "Signing unavailable",
  awaitingResponse: "Awaiting your response",
  download: "Download",
  certificate: "Certificate",
  sign: "Review & sign",
  empty: "No documents yet",
  emptyDescription: "Documents your property manager delivers will appear here.",
};

export const residentDocumentsCopy: Record<AuthEntryLocale, typeof english> = {
  "en-US": english,
  "es-MX": {
    title: "Documentos",
    description: "Consulta los contratos de renta y avisos que comparte el equipo que administra tu propiedad. El registro de entrega conserva el certificado de firma electrónica de los documentos firmados.",
    total: (count) => `${count.toLocaleString("es-MX")} ${count === 1 ? "documento entregado" : "documentos entregados"}`,
    agreements: "Contratos de renta para firmar",
    preview: "Vista previa de documentos",
    previewDescription: "Este ejemplo muestra los documentos entregados mientras Supabase no está conectado.",
    unavailable: "Documentos no disponibles",
    retry: "Actualiza la página e inténtalo de nuevo.",
    request: (id) => `Referencia de la solicitud ${id}.`,
    delivered: "Documentos entregados",
    deliveredOn: "entregado el",
    signed: "Firmado",
    acknowledged: "Recepción confirmada",
    signatureRequested: "Firma solicitada",
    signingUnavailable: "La firma no está disponible",
    awaitingResponse: "En espera de tu respuesta",
    download: "Descargar",
    certificate: "Certificado",
    sign: "Revisar y firmar",
    empty: "Todavía no hay documentos",
    emptyDescription: "Aquí aparecerán los documentos que te entregue el equipo que administra tu propiedad.",
  },
};

const spanishDocumentTypes = new Map([
  ["lease", "Contrato de renta"],
  ["signed_lease", "Contrato de renta firmado"],
  ["rental_agreement_source", "Contrato para revisión"],
  ["notice", "Aviso"],
  ["policy", "Reglamento"],
  ["payment_receipt", "Recibo de pago"],
  ["deposit_evidence", "Comprobante de depósito"],
]);

export function residentDocumentType(documentType: string, locale: AuthEntryLocale) {
  return (locale === "es-MX" ? spanishDocumentTypes.get(documentType) : undefined) ?? documentType.replaceAll("_", " ");
}
