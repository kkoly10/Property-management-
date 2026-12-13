import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/crecy/page-header";
import { queueRecordId } from "@/lib/data/queue-cursor";
import type { WorkspaceClosurePaymentBlockers } from "@/lib/data/workspace-closure-payment-blockers";

type PaymentReference = { paymentId: string; paymentReference: string };
const closurePath = "/settings/organization-closure";
const views = {
  dispute: { path: `${closurePath}/disputes`, title: "Open payment disputes", label: "open disputes", dateLabel: "Opened",
    name: "Dispute", historyLabel: "Review dispute history" },
  refund: { path: `${closurePath}/refunds`, title: "Pending refunds", label: "pending refunds", dateLabel: "Requested",
    name: "Refund", historyLabel: "Review refund history" },
  payment: { path: `${closurePath}/payments`, title: "Pending payments", label: "pending payments", dateLabel: "Created",
    name: "Payment", historyLabel: "Review payment" },
};

export async function WorkspaceClosurePaymentBlockerPage<Item extends PaymentReference>({ kind, searchParams, read, present }: {
  kind: keyof typeof views; searchParams: Promise<{ after?: string | string[] }>;
  read: (afterId: string | null, invalidCursor: boolean) => Promise<WorkspaceClosurePaymentBlockers<Item>>;
  present: (item: Item) => { id: string; status: string; date: string };
}) {
  const view = views[kind];
  const query = await searchParams;
  const after = queueRecordId(query.after);
  const result = await read(after, query.after !== undefined && !after);
  if (result.mode === "workspace_required") redirect("/app");
  const current = query.after === undefined ? view.path : `${view.path}?after=${after ?? ""}`;

  return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
    <PageHeader title={view.title} description={result.mode === "ready" ? result.workspaceName : undefined}
      actions={<Button asChild variant="outline"><Link href={closurePath}>Back to closure readiness</Link></Button>} />
    {result.mode === "mfa" && <Alert variant="info">
      <AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(current)}`}>
        Continue to security check
      </Link></AlertDescription>
    </Alert>}
    {result.mode === "forbidden" && <Alert variant="info"><AlertTitle>Workspace ownership required</AlertTitle></Alert>}
    {result.mode === "unavailable" && <Alert variant="destructive"><AlertTitle>{view.name} review is temporarily unavailable</AlertTitle></Alert>}
    {result.mode === "cursor_unavailable" && <Alert variant="info">
      <AlertTitle>This {kind} page is unavailable</AlertTitle>
      <AlertDescription><Link className="underline" href={view.path}>First page</Link></AlertDescription>
    </Alert>}
    {result.mode === "ready" && <>
      <Card><CardContent className="py-3">
        <p className="text-sm text-muted-foreground">Showing {result.items.length} of {result.total} {view.label}</p>
        {result.items.length ? <ul className="divide-y">
          {result.items.map((item) => {
            const { id, status, date } = present(item);
            const paymentPath = `/app/payments/${item.paymentId}`;
            const href = kind === "payment" ? paymentPath : `${paymentPath}#payment-${kind}-${id}`;
            return <li key={id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div className="space-y-1">
                <h2 className="break-words font-medium">{item.paymentReference}</h2>
                <p>{status} · {view.dateLabel} <time dateTime={date}>{date.slice(0, 10)}</time></p>
              </div>
              <Link className="underline underline-offset-4" href={href}>{view.historyLabel}</Link>
            </li>;
          })}
        </ul> : <p className="py-2 text-sm">{after ? `No more ${view.label}.` : `No ${view.label} to review.`}</p>}
      </CardContent></Card>
      {(after || result.nextId) && <nav aria-label={`${view.name} review pages`} className="flex flex-wrap gap-2">
        {after && <Button asChild variant="outline"><Link href={view.path}>First page</Link></Button>}
        {result.nextId && <Button asChild variant="outline"><Link rel="next" href={`${view.path}?after=${result.nextId}`}>Next page</Link></Button>}
      </nav>}
    </>}
  </main>;
}
