import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/crecy/page-header";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getWorkspaceClosureDepositBlockers } from "@/lib/data/workspace-closure-deposits";

const path = "/settings/organization-closure/deposits";
const tenancyStates = {
  scheduled: "Scheduled tenancy", active: "Active tenancy", notice_given: "Notice given",
  move_out_in_progress: "Move-out in progress", closed: "Closed tenancy",
};

export default async function WorkspaceClosureDepositBlockersPage({ searchParams }: { searchParams: Promise<{ after?: string }> }) {
  const query = await searchParams;
  const after = queueRecordId(query.after);
  const result = await getWorkspaceClosureDepositBlockers(after);
  if (result.mode === "workspace_required") redirect("/app");
  const current = after ? `${path}?after=${after}` : path;

  return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
    <PageHeader title="Unresolved recorded deposits" description={result.mode === "ready" ? result.workspaceName : undefined}
      actions={<Button asChild variant="outline"><Link href="/settings/organization-closure">Back to closure readiness</Link></Button>} />
    {result.mode === "mfa" && <Alert variant="info">
      <AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(current)}`}>
        Continue to security check
      </Link></AlertDescription>
    </Alert>}
    {result.mode === "forbidden" && <Alert variant="info"><AlertTitle>Workspace ownership required</AlertTitle></Alert>}
    {result.mode === "unavailable" && <Alert variant="destructive"><AlertTitle>Deposit review is temporarily unavailable</AlertTitle></Alert>}
    {result.mode === "cursor_unavailable" && <Alert variant="info">
      <AlertTitle>This page is unavailable</AlertTitle>
      <AlertDescription><Link className="underline" href={path}>First page</Link></AlertDescription>
    </Alert>}
    {result.mode === "ready" && <>
      <Card><CardContent className="py-3">
        {result.items.length > 0 ? <ul className="divide-y">
          {result.items.map((item) => <li key={item.tenancyId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div className="space-y-1">
              <h2 className="break-words font-medium">{item.propertyName} · {item.unitCode}</h2>
              <p className="text-muted-foreground">{tenancyStates[item.tenancyStatus]}</p>
              <p>{[item.heldFunds && "Recorded funds await disposition", item.receiptShortfall && "Recorded receipts below obligation"]
                .filter(Boolean).join(" · ")}</p>
            </div>
            <Link className="underline underline-offset-4" href={`/app/tenancies/${item.tenancyId}/closeout#tenancy-deposit`}>
              Review deposit register
            </Link>
          </li>)}
        </ul> : <p className="py-2 text-sm">{after ? "No more unresolved recorded deposits." : "No unresolved recorded deposits to review."}</p>}
      </CardContent></Card>
      {(after || result.nextId) && <nav aria-label="Deposit review pages" className="flex flex-wrap gap-2">
        {after && <Button asChild variant="outline"><Link href={path}>First page</Link></Button>}
        {result.nextId && <Button asChild variant="outline"><Link rel="next" href={`${path}?after=${result.nextId}`}>Next page</Link></Button>}
      </nav>}
    </>}
  </main>;
}
