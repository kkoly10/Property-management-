import Link from "next/link";
import { ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getOwnerPortalRemittanceHistory } from "@/lib/data/owner-remittance-history";
import { queueCursorId } from "@/lib/data/queue-cursor";

export const dynamic = "force-dynamic";

const path = "/owner/distributions";
const view = "owner-distributions";
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export default async function OwnerDistributionsPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const { after } = await searchParams;
  const afterId = queueCursorId(after, view);
  const history = after !== undefined && !afterId
    ? { mode: "cursorUnavailable" as const }
    : await getOwnerPortalRemittanceHistory(afterId);

  return (
    <OwnerShell chromeTitle="Financial records" chromeDescription="Recorded owner distributions">
      <div className="mx-auto max-w-4xl space-y-6">
        <PageHeader title="Distribution history" description="Review remittances your property operator recorded as paid outside Crecy." />
        {history.mode === "cursorUnavailable" ? (
          <Alert variant="info">
            <AlertTitle>Distribution page unavailable</AlertTitle>
            <AlertDescription><Link href={path} className="font-medium underline">Start from the first page</Link></AlertDescription>
          </Alert>
        ) : history.mode === "unavailable" ? (
          <Alert variant="destructive">
            <AlertTitle>Distribution history unavailable</AlertTitle>
            <AlertDescription>Refresh and try again.</AlertDescription>
          </Alert>
        ) : (
          <>
            {history.mode === "setup" ? <Alert variant="info">
              <AlertTitle>Distribution preview</AlertTitle>
              <AlertDescription>Connect your owner account to see your recorded distributions.</AlertDescription>
            </Alert> : null}
            {history.items.length ? (
              <ul aria-label="Recorded distributions" className="divide-y overflow-hidden rounded-xl border bg-card">
                {history.items.map((item) => (
                  <li key={item.remittanceId} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                    <div className="min-w-0 space-y-1">
                      <p className="font-semibold">{item.propertyName ?? item.publicReference}</p>
                      <p className="text-sm text-muted-foreground">
                        Paid <time dateTime={item.paidOn}>{date.format(new Date(`${item.paidOn}T00:00:00Z`))}</time>
                      </p>
                      {item.propertyName ? <p className="break-all text-sm text-muted-foreground">Receipt {item.publicReference}</p> : null}
                      {item.externalReference ? <p className="break-all text-sm text-muted-foreground">External reference {item.externalReference}</p> : null}
                      {item.statementSnapshotId ? (
                        <Link href={`/owner/statements/${item.statementSnapshotId}`} className="inline-flex min-h-9 items-center text-sm font-semibold text-primary underline-offset-4 hover:underline">
                          View linked statement
                        </Link>
                      ) : <p className="text-xs text-muted-foreground">No linked statement</p>}
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Amount · {item.currencyCode}</p>
                      <p data-financial-value className="mt-1 font-mono font-medium">
                        {new Intl.NumberFormat("en-US", { style: "currency", currency: item.currencyCode }).format(item.amountMinor / 100)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <EmptyState icon={ReceiptText} title={afterId ? "No recorded distributions on this page" : "No recorded distributions"} />}
            <QueuePagination path={path} view={view} afterId={afterId} nextId={history.nextId} />
          </>
        )}
      </div>
    </OwnerShell>
  );
}
