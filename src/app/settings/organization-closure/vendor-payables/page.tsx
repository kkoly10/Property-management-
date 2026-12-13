import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/crecy/page-header";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getWorkspaceClosureVendorPayableBlockers } from "@/lib/data/workspace-closure-vendor-payables";

const closurePath = "/settings/organization-closure";
const path = `${closurePath}/vendor-payables`;

export default async function WorkspaceClosureVendorPayableBlockersPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const query = await searchParams;
  const after = queueRecordId(query.after);
  const result = await getWorkspaceClosureVendorPayableBlockers(after, query.after !== undefined && !after);
  if (result.mode === "workspace_required") redirect("/app");
  const current = query.after === undefined ? path : `${path}?after=${after ?? ""}`;

  return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
    <PageHeader title="Vendor costs awaiting settlement" description={result.mode === "ready" ? result.workspaceName : undefined}
      actions={<Button asChild variant="outline"><Link href={closurePath}>Back to closure readiness</Link></Button>} />
    {result.mode === "mfa" && <Alert variant="info">
      <AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(current)}`}>
        Continue to security check
      </Link></AlertDescription>
    </Alert>}
    {result.mode === "forbidden" && <Alert variant="info"><AlertTitle>Workspace ownership required</AlertTitle></Alert>}
    {result.mode === "unavailable" && <Alert variant="destructive"><AlertTitle>Vendor payable review is temporarily unavailable</AlertTitle></Alert>}
    {result.mode === "cursor_unavailable" && <Alert variant="info">
      <AlertTitle>This vendor payable page is unavailable</AlertTitle>
      <AlertDescription><Link className="underline" href={path}>First page</Link></AlertDescription>
    </Alert>}
    {result.mode === "ready" && <>
      <Card><CardContent className="py-3">
        <p className="text-sm text-muted-foreground">Showing {result.items.length} of {result.total} unsettled vendor payables</p>
        {result.items.length ? <ul aria-label="Vendor payables awaiting settlement" className="divide-y">
          {result.items.map((item) => <li key={item.costTransactionId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div className="space-y-1">
              <h2 className="break-words font-medium">{item.workOrderReference}</h2>
              <p>Cost posted <time dateTime={item.costDate}>{item.costDate}</time></p>
            </div>
            <Link className="underline underline-offset-4" href={`/app/maintenance/${item.requestId}#vendor-payable-${item.workOrderId}`}>
              Review vendor payable
            </Link>
          </li>)}
        </ul> : <p className="py-2 text-sm">{after ? "No more unsettled vendor payables." : "No unsettled vendor payables to review."}</p>}
      </CardContent></Card>
      {(after || result.nextId) && <nav aria-label="Vendor payable review pages" className="flex flex-wrap gap-2">
        {after && <Button asChild variant="outline"><Link href={path}>First page</Link></Button>}
        {result.nextId && <Button asChild variant="outline"><Link rel="next" href={`${path}?after=${result.nextId}`}>Next page</Link></Button>}
      </nav>}
    </>}
  </main>;
}
