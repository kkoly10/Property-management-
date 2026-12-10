import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getOperatorOwnerStatementWorkspace, type OwnerRemittance } from "@/lib/data/owner-statements";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { ownerRemittanceHistoryPath } from "@/lib/owner-statements/remittance-history";
import { getActiveOrganizationId } from "@/lib/organization/context";

export const dynamic = "force-dynamic";

const pageSize = 20;
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const timestamp = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const money = (receipt: OwnerRemittance) => new Intl.NumberFormat("en-US", { style: "currency", currency: receipt.currencyCode }).format(receipt.amountMinor / 100);
const paidDate = (receipt: OwnerRemittance) => date.format(new Date(`${receipt.paidOn}T12:00:00Z`));

function RemittanceReceipt({ receipt }: { receipt: OwnerRemittance }) {
  return <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6" aria-label="Recorded external payment">
    <div>
      <p className="text-sm text-muted-foreground">Recorded as paid outside Crecy</p>
      <p className="mt-1 font-mono text-3xl font-semibold">{money(receipt)}</p>
    </div>
    <dl className="grid gap-4 border-t pt-5 text-sm sm:grid-cols-2">
      <div><dt className="text-muted-foreground">Paid date</dt><dd className="mt-1 font-medium"><time dateTime={receipt.paidOn}>{paidDate(receipt)}</time></dd></div>
      <div><dt className="text-muted-foreground">Recorded at</dt><dd className="mt-1 font-medium"><time dateTime={receipt.recordedAt}>{timestamp.format(new Date(receipt.recordedAt))} UTC</time></dd></div>
      <div><dt className="text-muted-foreground">External reference</dt><dd className="mt-1 break-words font-medium">{receipt.externalReference ?? "Not provided"}</dd></div>
    </dl>
    {receipt.statementSnapshotId ? <a className="inline-block text-sm font-medium underline"
      href={`/api/v1/owner-statements/${receipt.statementSnapshotId}/export`}>Download linked statement CSV</a>
      : <p className="text-sm text-muted-foreground">This receipt has no linked statement.</p>}
  </section>;
}

export default async function OwnerRemittanceHistoryPage({ params, searchParams }: {
  params: Promise<{ ownerEntityId: string }>;
  searchParams: Promise<{ propertyId?: string; receipt?: string; after?: string }>;
}) {
  const [organizationId, { ownerEntityId }, query] = await Promise.all([getActiveOrganizationId(), params, searchParams]);
  const propertyId = queueRecordId(query.propertyId);
  const receiptId = queueRecordId(query.receipt);
  if (!queueRecordId(ownerEntityId) || !propertyId || (query.receipt !== undefined && !receiptId)) notFound();

  const workspace = await getOperatorOwnerStatementWorkspace(organizationId);
  if (workspace.mode === "error") return <Alert variant="info">
    <AlertTitle>Remittance history unavailable</AlertTitle>
    <AlertDescription>Refresh and try again. Request {workspace.requestId}.</AlertDescription>
  </Alert>;
  const owner = workspace.owners.find((row) => row.ownerEntityId === ownerEntityId && row.propertyId === propertyId
    && (workspace.mode === "setup" || row.organizationId === organizationId));
  if (!owner) notFound();

  const path = ownerRemittanceHistoryPath(ownerEntityId, propertyId);
  const ownerPath = `/app/owner-statements/${ownerEntityId}?${new URLSearchParams({ propertyId })}`;
  const afterId = queueCursorId(query.after, "remittances");
  const description = `${owner.ownerName} · ${owner.propertyName}`;
  if (receiptId) {
    const receipt = owner.remittances.find((item) => item.remittanceId === receiptId);
    if (!receipt) notFound();
    const back = afterId && owner.remittances.some((item) => item.remittanceId === afterId)
      ? ownerRemittanceHistoryPath(ownerEntityId, propertyId, { after: afterId }) : path;
    return <div className="space-y-6">
      <Button asChild variant="ghost" size="sm"><Link href={back}><ArrowLeft aria-hidden="true" className="h-4 w-4" />Remittance history</Link></Button>
      <PageHeader title={receipt.publicReference} description={description} />
      <RemittanceReceipt receipt={receipt} />
    </div>;
  }

  const receipts = owner.remittances.toSorted((left, right) => right.paidOn.localeCompare(left.paidOn)
    || Date.parse(right.recordedAt) - Date.parse(left.recordedAt) || right.remittanceId.localeCompare(left.remittanceId));
  const position = afterId ? receipts.findIndex((item) => item.remittanceId === afterId) : -1;
  const invalidPage = query.after !== undefined && position < 0;
  const items = invalidPage ? [] : receipts.slice(position + 1, position + 1 + pageSize);
  const nextId = position + 1 + pageSize < receipts.length ? items.at(-1)?.remittanceId : undefined;
  return <div className="space-y-6">
    <Button asChild variant="ghost" size="sm"><Link href={ownerPath}><ArrowLeft aria-hidden="true" className="h-4 w-4" />Owner statement</Link></Button>
    <PageHeader title="Remittance history" description={description} />
    {invalidPage ? <Alert variant="info">
      <AlertTitle>Remittance page unavailable</AlertTitle>
      <AlertDescription><Link href={path} className="font-medium underline">Start from the first page</Link></AlertDescription>
    </Alert> : <>
      <p className="text-sm text-muted-foreground">{receipts.length} recorded {receipts.length === 1 ? "remittance" : "remittances"}</p>
      {items.length ? <ul aria-label="External remittances" className="divide-y rounded-xl border bg-card">
        {items.map((item) => <li key={item.remittanceId} className="flex flex-wrap items-center justify-between gap-4 p-4 text-sm">
          <div>
            <Link href={ownerRemittanceHistoryPath(ownerEntityId, propertyId, { receipt: item.remittanceId, after: afterId ?? undefined })}
              className="font-semibold text-primary underline-offset-4 hover:underline">{item.publicReference}</Link>
            <p className="mt-1 break-words text-muted-foreground">Paid <time dateTime={item.paidOn}>{paidDate(item)}</time>{item.externalReference ? ` · ${item.externalReference}` : ""}</p>
          </div>
          <p className="font-mono font-semibold">{money(item)}</p>
        </li>)}
      </ul> : <p className="rounded-xl border p-5 text-sm text-muted-foreground">No remittances on this page.</p>}
      {afterId || nextId ? <nav aria-label="Remittance pages" className="flex flex-wrap gap-4 text-sm">
        {afterId ? <Link href={path} className="font-medium underline">First page</Link> : null}
        {nextId ? <Link href={ownerRemittanceHistoryPath(ownerEntityId, propertyId, { after: nextId })} rel="next" className="font-medium underline">Next page</Link> : null}
      </nav> : null}
    </>}
  </div>;
}
