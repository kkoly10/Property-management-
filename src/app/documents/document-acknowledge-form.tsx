"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { documentAcknowledgementRejectionSchema, documentReceiptSchema, type DocumentAcknowledgementErrorCode } from "@/lib/validation/documents";

const labels = {
  "en-US": { action: "Acknowledge receipt", complete: "Receipt acknowledged", retry: "Retry the same acknowledgement",
    unconfirmed: "Acknowledgement could not be confirmed", retryDetail: "Retry the same request to recover its recorded result.",
    changed: "Reopen the original delivery to review its receipt.", rejected: "Not recorded" },
  "es-MX": { action: "Confirmar recepción", complete: "Recepción confirmada", retry: "Reintentar el mismo acuse de recibo",
    unconfirmed: "No se pudo confirmar el acuse", retryDetail: "Vuelve a enviar la misma solicitud para recuperar el resultado registrado.",
    changed: "Vuelve a abrir la entrega original para revisar su acuse de recibo.", rejected: "No se registró el acuse" },
};

const spanishRejections: Record<Exclude<DocumentAcknowledgementErrorCode, "COMMAND_IN_PROGRESS">, string> = {
  INVALID_ACKNOWLEDGEMENT: "Revisa los datos del acuse de recibo.",
  AUTHENTICATION_REQUIRED: "Inicia sesión para confirmar la recepción de este documento.",
  DOCUMENT_DELIVERY_FORBIDDEN: "Este documento se entregó a otro destinatario.",
  DOCUMENT_DELIVERY_NOT_FOUND: "La entrega no está disponible.",
  DOCUMENT_DELIVERY_ALREADY_ACKNOWLEDGED: "Ya registraste este acuse de recibo.",
  DOCUMENT_ALREADY_SIGNED: "El documento ya tiene una firma registrada.",
  IDEMPOTENCY_CONFLICT: "Este intento ya no coincide con el acuse de recibo original.",
};

const rejectionStatuses = new Set([400, 401, 403, 404, 409, 422]);
type Attempt = { endpoint: string; body: string; key: string; unconfirmed: boolean };
type Feedback = { kind: "unconfirmed" | "changed" } | { kind: "rejected"; message: string };

/**
 * A lightweight "I have received this" acknowledgement, for delivered notices that do not need a
 * signature. Signing is a separate, deliberate ceremony (see /documents/[deliveryId]/sign) that records
 * a court-defensible signature; this records only receipt (`received`), so a resident is never made to
 * "sign" a notice they merely need to have seen.
 */
export function DocumentAcknowledgeForm({
  deliveryId,
  organizationId,
  evidenceHash,
  acknowledged,
  disabled,
  locale = "en-US",
}: {
  deliveryId: string;
  organizationId: string;
  evidenceHash: string | null;
  acknowledged: boolean;
  disabled: boolean;
  locale?: AuthEntryLocale;
}) {
  const router = useRouter();
  const copy = labels[locale];
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [completed, setCompleted] = useState<Attempt | null>(null);
  const attempt = useRef<Attempt | null>(null);
  const inFlight = useRef(false);
  const endpoint = `/api/v1/document-deliveries/${deliveryId}/acknowledgements`;
  const body = evidenceHash ? JSON.stringify({ organizationId, acknowledgementType: "received", evidenceHash }) : null;

  if (acknowledged || (completed?.endpoint === endpoint && completed.body === body)) {
    return <Badge variant="success" className="gap-1"><CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />{copy.complete}</Badge>;
  }

  async function acknowledge() {
    if (disabled || !body || inFlight.current) return;
    if (attempt.current && (attempt.current.endpoint !== endpoint || attempt.current.body !== body)) {
      setFeedback({ kind: "changed" });
      return;
    }
    const operation = attempt.current ??= { endpoint, body, key: crypto.randomUUID(), unconfirmed: false };
    inFlight.current = true;
    setPending(true);
    setFeedback(null);
    function unconfirmed() {
      operation.unconfirmed = true;
      setFeedback({ kind: "unconfirmed" });
    }
    try {
      const response = await fetch(operation.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": operation.key },
        body: operation.body,
      });
      const result: unknown = await response.json().catch(() => null);
      const receipt = documentReceiptSchema.safeParse(result);
      if (response.status === 201 && receipt.success && receipt.data.documentDeliveryId === deliveryId) {
        attempt.current = null;
        setCompleted(operation);
        router.refresh();
        return;
      }
      const rejection = documentAcknowledgementRejectionSchema.safeParse(result);
      if (!operation.unconfirmed && rejectionStatuses.has(response.status) && rejection.success
        && rejection.data.code !== "COMMAND_IN_PROGRESS") {
        attempt.current = null;
        const { code, error } = rejection.data;
        setFeedback({ kind: "rejected", message: locale === "es-MX" ? spanishRejections[code] : error });
      } else {
        unconfirmed();
      }
    } catch {
      unconfirmed();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <div className="flex flex-col items-stretch gap-2 sm:items-end">
    <Button size="sm" variant="ghost" className="w-full sm:w-auto" disabled={disabled || pending || !evidenceHash} onClick={acknowledge}>
      {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}{feedback?.kind === "unconfirmed" ? copy.retry : copy.action}
    </Button>
    {feedback ? <Alert variant="destructive" className="text-left">
      <AlertTitle>{feedback.kind === "rejected" ? copy.rejected : copy.unconfirmed}</AlertTitle>
      <AlertDescription>{feedback.kind === "rejected" ? feedback.message : feedback.kind === "changed" ? copy.changed : copy.retryDetail}</AlertDescription>
    </Alert> : null}
  </div>;
}
