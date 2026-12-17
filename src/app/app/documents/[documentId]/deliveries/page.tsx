import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { getOperatorDocumentDeliveryHistory, type OperatorDocumentDelivery } from "@/lib/data/operator-document-deliveries";
import { getActiveOrganizationId } from "@/lib/organization/context";

export const dynamic = "force-dynamic";

const channel = { portal: "Portal delivery", email: "Email notification", secure_link: "Secure link email" };
const portalStatus = {
  delivered: "Published to portal", queued: "Portal delivery pending", sent: "Portal delivery unconfirmed",
  failed: "Portal delivery failed", revoked: "Document access revoked",
};
const emailStatus = {
  queued: "Email queued", processing: "Email processing", accepted: "Accepted by email provider", delivered: "Delivered to mail server",
  delayed: "Mail delivery delayed", bounced: "Email bounced", retrying: "Email retry pending", failed: "Email delivery failed",
  canceled: "Email canceled", unavailable: "Email status unavailable",
};
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function DeliveryRecord({ item }: { item: OperatorDocumentDelivery }) {
  const status = item.channel === "portal" ? portalStatus[item.documentStatus] : emailStatus[item.emailStatus ?? "unavailable"];
  const occurredAt = item.channel === "portal" ? item.documentDeliveredAt : item.emailStatusAt;
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="font-semibold">{channel[item.channel]}</h2>
      <Badge variant="neutral">{status}</Badge>
      {item.channel !== "portal" && item.documentStatus === "revoked" ? <Badge variant="neutral">Document access revoked</Badge> : null}
    </div>
    <p className="mt-2 text-sm text-muted-foreground">
      Version {item.versionNumber}{item.recipientKind ? ` · ${item.recipientKind === "owner" ? "Owner" : "Resident"}` : ""}
      {" · Recorded "}<time dateTime={item.createdAt}>{date.format(new Date(item.createdAt))} UTC</time>
    </p>
    {occurredAt ? <p className="mt-1 text-sm text-muted-foreground">
      {item.channel === "portal" ? "Published " : "Email event "}<time dateTime={occurredAt}>{date.format(new Date(occurredAt))} UTC</time>
    </p> : null}
  </>;
}

export default async function DocumentDeliveryHistoryPage({ params, searchParams }: {
  params: Promise<{ documentId: string }>;
  searchParams: Promise<{ after?: string; delivery?: string }>;
}) {
  const [organizationId, { documentId }, query] = await Promise.all([getActiveOrganizationId(), params, searchParams]);
  const path = `/app/documents/${documentId}/deliveries`;
  const deliveryId = queueRecordId(query.delivery);
  const afterId = queueCursorId(query.after, "deliveries");
  if (query.delivery !== undefined && !deliveryId) notFound();
  const invalidPage = query.after !== undefined && (!afterId || deliveryId !== null);
  const state = invalidPage ? { mode: "cursorUnavailable" as const }
    : await getOperatorDocumentDeliveryHistory(organizationId, documentId, afterId, deliveryId);
  if (state.mode === "missing") notFound();

  return <div className="mx-auto max-w-4xl space-y-6">
    <Button asChild variant="ghost" size="sm" className="-ml-2">
      <Link href="/app/documents"><ArrowLeft aria-hidden="true" className="h-4 w-4" />Documents</Link>
    </Button>
    <PageHeader title={deliveryId ? "Delivery status" : "Delivery history"} description={state.mode === "ready" ? state.documentTitle : undefined}
      actions={deliveryId ? <Button asChild variant="outline" size="sm"><Link href={path}>All deliveries</Link></Button> : undefined} />
    {state.mode === "ready" ? <>
      {state.total !== null ? <p className="text-sm text-muted-foreground">{state.total} recorded {state.total === 1 ? "delivery" : "deliveries"}</p> : null}
      {state.items.length ? <ul aria-label="Recorded deliveries" className="divide-y rounded-xl border bg-card">
        {state.items.map((item) => <li key={item.deliveryId} className="space-y-3 p-5">
          <DeliveryRecord item={item} />
          {!deliveryId ? <Link href={{ pathname: path, query: { delivery: item.deliveryId } }} className="inline-block text-sm font-medium text-primary hover:underline"
            aria-label={`View delivery status for version ${item.versionNumber}, ${channel[item.channel].toLowerCase()}`}>
            View delivery status
          </Link> : null}
        </li>)}
      </ul> : <p className="rounded-xl border p-5 text-sm text-muted-foreground">{afterId ? "No deliveries on this page." : "No deliveries have been recorded."}</p>}
      {!deliveryId ? <QueuePagination path={path} view="deliveries" afterId={afterId} nextId={state.nextId} /> : null}
    </> : state.mode === "cursorUnavailable" ? <Alert variant="info">
      <AlertTitle>Delivery page unavailable</AlertTitle>
      <AlertDescription><Link href={path} className="font-medium underline">Return to the first page</Link></AlertDescription>
    </Alert> : state.mode === "error" ? <Alert variant="destructive">
      <AlertTitle>Delivery status unavailable</AlertTitle><AlertDescription>Refresh and try again. Request {state.requestId}.</AlertDescription>
    </Alert> : <p className="text-sm text-muted-foreground">Delivery history is available in a connected workspace.</p>}
  </div>;
}
