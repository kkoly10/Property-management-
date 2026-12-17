import Link from "next/link";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { DeliveryRecipient, RecipientDocumentDeliveriesState } from "@/lib/data/documents";
import { portalHref } from "@/lib/portal-href";

export function RecipientDeliveryRegisterNavigation({ path, relationshipType, deliveries, locale = "en-US" }: {
  path: string;
  relationshipType: DeliveryRecipient["relationshipType"];
  deliveries: RecipientDocumentDeliveriesState;
  locale?: AuthEntryLocale;
}) {
  if (deliveries.mode === "error") return null;
  const spanish = locale === "es-MX";
  const returnHref = portalHref(path, locale);
  if (deliveries.invalidCursor) return (
    <Alert variant="info">
      <AlertTitle>{spanish ? "Esta página de documentos no está disponible" : "Document page unavailable"}</AlertTitle>
      <AlertDescription>
        <Link className="font-semibold underline" href={returnHref}>{spanish ? "Volver a la primera página" : "Return to the first page"}</Link>
        {spanish ? " para consultar el registro actual." : " to see your current register."}
      </AlertDescription>
    </Alert>
  );
  if (deliveries.isExact) return (
    <div className="space-y-3">
      {deliveries.items.length === 0 ? <Alert variant="info">
        <AlertTitle>{spanish ? "La entrega no está disponible" : "Delivery unavailable"}</AlertTitle>
        <AlertDescription>{spanish ? "No se pudo abrir esta entrega." : "This document delivery could not be opened."}</AlertDescription>
      </Alert> : null}
      <Button asChild variant="outline" size="sm"><Link href={returnHref}>{spanish ? "Volver al registro de documentos" : "Back to document register"}</Link></Button>
    </div>
  );

  return (
    <QueuePagination path={path} view={relationshipType} afterId={deliveries.afterId} nextId={deliveries.nextId} locale={locale} />
  );
}
