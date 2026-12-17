import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/crecy/page-header";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getWorkspaceClosurePendingSignatureBlockers } from "@/lib/data/workspace-closure-signatures";

const closurePath = "/settings/organization-closure";
const path = `${closurePath}/signatures`;
const deliveryStatus = { queued: "Delivery queued", sent: "Delivery sent", delivered: "Delivery recorded" };
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function SignatureDate({ value }: { value: string }) {
  return <time dateTime={value}>{date.format(new Date(value))} UTC</time>;
}

export default async function WorkspaceClosurePendingSignatureBlockersPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const query = await searchParams;
  const after = queueRecordId(query.after);
  const result = await getWorkspaceClosurePendingSignatureBlockers(after, query.after !== undefined && !after);
  if (result.mode === "workspace_required") redirect("/app");
  const current = query.after === undefined ? path : `${path}?after=${after ?? ""}`;

  return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
    <PageHeader title="Pending document signatures" description={result.mode === "ready" ? result.workspaceName : undefined}
      actions={<Button asChild variant="outline"><Link href={closurePath}>Back to closure readiness</Link></Button>} />
    {result.mode === "mfa" && <Alert variant="info">
      <AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(current)}`}>
        Continue to security check
      </Link></AlertDescription>
    </Alert>}
    {result.mode === "forbidden" && <Alert variant="info"><AlertTitle>Workspace ownership required</AlertTitle></Alert>}
    {result.mode === "unavailable" && <Alert variant="destructive"><AlertTitle>Pending signature review is temporarily unavailable</AlertTitle></Alert>}
    {result.mode === "cursor_unavailable" && <Alert variant="info">
      <AlertTitle>This pending signature page is unavailable</AlertTitle>
      <AlertDescription><Link className="underline" href={path}>First page</Link></AlertDescription>
    </Alert>}
    {result.mode === "ready" && <>
      {result.unavailableCount > 0 && <Alert variant="info">
        <AlertTitle>Some pending signature deliveries are unavailable</AlertTitle>
        <AlertDescription>{result.unavailableCount} {result.unavailableCount === 1 ? "request still blocks" : "requests still block"} the intake pause. The delivery details are unavailable in this list.</AlertDescription>
      </Alert>}
      <Card><CardContent className="space-y-2 py-3">
        <p className="text-sm text-muted-foreground">Pending requests block the intake pause. Check the expiry here and open the exact delivery for its status.</p>
        <p className="text-sm text-muted-foreground">Showing {result.items.length} of {result.total} pending document signatures</p>
        {result.items.length ? <ul aria-label="Pending signature requests" className="divide-y">
          {result.items.map((item) => <li key={item.deliveryId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div className="min-w-0 space-y-1">
              <h2 className="break-words font-medium">{item.documentTitle}</h2>
              <p>Version {item.versionNumber} · {deliveryStatus[item.status]}</p>
              <p>Requested <SignatureDate value={item.requestedAt} /> · {item.expiresAt
                ? <>Expires <SignatureDate value={item.expiresAt} /></>
                : "No expiry recorded"}</p>
            </div>
            <Link className="underline underline-offset-4" href={`/app/documents/${item.documentId}/deliveries?delivery=${item.deliveryId}`}>
              Review delivery status
            </Link>
          </li>)}
        </ul> : <p className="py-2 text-sm">No pending signatures with a reviewable delivery on this page.</p>}
      </CardContent></Card>
      {(after || result.nextId) && <nav aria-label="Pending signature review pages" className="flex flex-wrap gap-2">
        {after && <Button asChild variant="outline"><Link href={path}>First page</Link></Button>}
        {result.nextId && <Button asChild variant="outline"><Link rel="next" href={`${path}?after=${result.nextId}`}>Next page</Link></Button>}
      </nav>}
    </>}
  </main>;
}
