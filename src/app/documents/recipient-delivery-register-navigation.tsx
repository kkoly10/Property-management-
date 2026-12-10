import Link from "next/link";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { DeliveryRecipient, RecipientDocumentDeliveriesState } from "@/lib/data/documents";

export function RecipientDeliveryRegisterNavigation({ path, relationshipType, deliveries }: {
  path: string;
  relationshipType: DeliveryRecipient["relationshipType"];
  deliveries: RecipientDocumentDeliveriesState;
}) {
  if (deliveries.mode === "error") return null;
  if (deliveries.invalidCursor) return (
    <Alert variant="info">
      <AlertTitle>Document page unavailable</AlertTitle>
      <AlertDescription><Link className="font-semibold underline" href={path}>Return to the first page</Link> to see your current register.</AlertDescription>
    </Alert>
  );
  if (deliveries.isExact) return (
    <div className="space-y-3">
      {deliveries.items.length === 0 ? <Alert variant="info">
        <AlertTitle>Delivery unavailable</AlertTitle>
        <AlertDescription>This document delivery could not be opened.</AlertDescription>
      </Alert> : null}
      <Button asChild variant="outline" size="sm"><Link href={path}>Back to document register</Link></Button>
    </div>
  );

  return (
    <QueuePagination path={path} view={relationshipType} afterId={deliveries.afterId} nextId={deliveries.nextId} />
  );
}
