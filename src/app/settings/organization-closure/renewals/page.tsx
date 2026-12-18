import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/crecy/page-header";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getWorkspaceClosureScheduledRenewalBlockers } from "@/lib/data/workspace-closure-renewals";
import { homeLabel } from "@/lib/format/home-label";

const closurePath = "/settings/organization-closure";
const path = `${closurePath}/renewals`;

export default async function WorkspaceClosureScheduledRenewalBlockersPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const query = await searchParams;
  const after = queueRecordId(query.after);
  const result = await getWorkspaceClosureScheduledRenewalBlockers(after, query.after !== undefined && !after);
  if (result.mode === "workspace_required") redirect("/app");
  const current = query.after === undefined ? path : `${path}?after=${after ?? ""}`;

  return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
    <PageHeader title="Signed renewals awaiting application" description={result.mode === "ready" ? result.workspaceName : undefined}
      actions={<Button asChild variant="outline"><Link href={closurePath}>Back to closure readiness</Link></Button>} />
    {result.mode === "mfa" && <Alert variant="info">
      <AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(current)}`}>
        Continue to security check
      </Link></AlertDescription>
    </Alert>}
    {result.mode === "forbidden" && <Alert variant="info"><AlertTitle>Workspace ownership required</AlertTitle></Alert>}
    {result.mode === "unavailable" && <Alert variant="destructive"><AlertTitle>Scheduled renewal review is temporarily unavailable</AlertTitle></Alert>}
    {result.mode === "cursor_unavailable" && <Alert variant="info">
      <AlertTitle>This scheduled renewal page is unavailable</AlertTitle>
      <AlertDescription><Link className="underline" href={path}>First page</Link></AlertDescription>
    </Alert>}
    {result.mode === "ready" && <>
      <Card><CardContent className="py-3">
        <p className="text-sm text-muted-foreground">Showing {result.items.length} of {result.total} scheduled renewals</p>
        {result.items.length ? <ul aria-label="Scheduled renewals" className="divide-y">
          {result.items.map((item) => <li key={item.renewalId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div className="space-y-1">
              <h2 className="break-words font-medium">{homeLabel(item.propertyName, item.unitCode)}</h2>
              <p><time dateTime={item.startOn}>{item.startOn}</time> to <time dateTime={item.endOn}>{item.endOn}</time></p>
            </div>
            <Link className="underline underline-offset-4" href={`/app/tenancies/${item.tenancyId}/renewal#scheduled-renewal-${item.renewalId}`}>
              Review scheduled renewal
            </Link>
          </li>)}
        </ul> : <p className="py-2 text-sm">{after ? "No more scheduled renewals." : "No scheduled renewals to review."}</p>}
      </CardContent></Card>
      {(after || result.nextId) && <nav aria-label="Scheduled renewal review pages" className="flex flex-wrap gap-2">
        {after && <Button asChild variant="outline"><Link href={path}>First page</Link></Button>}
        {result.nextId && <Button asChild variant="outline"><Link rel="next" href={`${path}?after=${result.nextId}`}>Next page</Link></Button>}
      </nav>}
    </>}
  </main>;
}
