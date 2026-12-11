import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/crecy/page-header";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getWorkspaceClosureDisputeBlockers } from "@/lib/data/workspace-closure-disputes";

const path = "/settings/organization-closure/disputes";
const states = {
  warning_needs_response: "Warning needs a response",
  warning_under_review: "Warning under review",
  needs_response: "Needs a response",
  under_review: "Under review",
};

export default async function WorkspaceClosureDisputeBlockersPage({ searchParams }: { searchParams: Promise<{ after?: string | string[] }> }) {
  const query = await searchParams;
  const after = queueRecordId(query.after);
  const result = await getWorkspaceClosureDisputeBlockers(after, query.after !== undefined && !after);
  if (result.mode === "workspace_required") redirect("/app");
  const current = query.after === undefined ? path : `${path}?after=${after ?? ""}`;

  return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
    <PageHeader title="Open payment disputes" description={result.mode === "ready" ? result.workspaceName : undefined}
      actions={<Button asChild variant="outline"><Link href="/settings/organization-closure">Back to closure readiness</Link></Button>} />
    {result.mode === "mfa" && <Alert variant="info">
      <AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(current)}`}>
        Continue to security check
      </Link></AlertDescription>
    </Alert>}
    {result.mode === "forbidden" && <Alert variant="info"><AlertTitle>Workspace ownership required</AlertTitle></Alert>}
    {result.mode === "unavailable" && <Alert variant="destructive"><AlertTitle>Dispute review is temporarily unavailable</AlertTitle></Alert>}
    {result.mode === "cursor_unavailable" && <Alert variant="info">
      <AlertTitle>This dispute page is unavailable</AlertTitle>
      <AlertDescription><Link className="underline" href={path}>First page</Link></AlertDescription>
    </Alert>}
    {result.mode === "ready" && <>
      <Card><CardContent className="py-3">
        <p className="text-sm text-muted-foreground">Showing {result.items.length} of {result.total} open disputes</p>
        {result.items.length ? <ul className="divide-y">
          {result.items.map((item) => <li key={item.disputeId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div className="space-y-1">
              <h2 className="break-words font-medium">{item.paymentReference}</h2>
              <p>{states[item.status]} · Opened <time dateTime={item.openedAt}>{item.openedAt.slice(0, 10)}</time></p>
            </div>
            <Link className="underline underline-offset-4" href={`/app/payments/${item.paymentId}#payment-dispute-${item.disputeId}`}>
              Review dispute history
            </Link>
          </li>)}
        </ul> : <p className="py-2 text-sm">{after ? "No more open disputes." : "No open disputes to review."}</p>}
      </CardContent></Card>
      {(after || result.nextId) && <nav aria-label="Dispute review pages" className="flex flex-wrap gap-2">
        {after && <Button asChild variant="outline"><Link href={path}>First page</Link></Button>}
        {result.nextId && <Button asChild variant="outline"><Link rel="next" href={`${path}?after=${result.nextId}`}>Next page</Link></Button>}
      </nav>}
    </>}
  </main>;
}
