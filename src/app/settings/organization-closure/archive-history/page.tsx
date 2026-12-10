import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/crecy/page-header";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getWorkspaceArchiveReviewHistory } from "@/lib/data/workspace-archive-review";
import { ArchiveReviewReceipts, archiveReviewHistoryPath as path } from "../archive-review-card";

export default async function WorkspaceArchiveReviewHistoryPage({ searchParams }: { searchParams: Promise<{ before?: string | string[] }> }) {
  const query = await searchParams;
  const before = queueRecordId(query.before);
  const invalidCursor = query.before !== undefined && before === null;
  const result = await getWorkspaceArchiveReviewHistory(before, invalidCursor);
  if (result.mode === "workspace_required") redirect("/app");
  const current = query.before === undefined ? path : `${path}?before=${before ?? ""}`;

  return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
    <PageHeader title="Archive review history" description={result.mode === "ready" ? result.workspaceName : undefined}
      actions={<Button asChild variant="outline"><Link href="/settings/organization-closure#archive-review">Back to archive review</Link></Button>} />
    {result.mode === "mfa" && <Alert variant="info">
      <AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(current)}`}>
        Continue to security check
      </Link></AlertDescription>
    </Alert>}
    {result.mode === "forbidden" && <Alert variant="info"><AlertTitle>Workspace ownership required</AlertTitle></Alert>}
    {result.mode === "unavailable" && <Alert variant="destructive"><AlertTitle>Archive review history is temporarily unavailable</AlertTitle></Alert>}
    {result.mode === "cursor_unavailable" && <Alert variant="info">
      <AlertTitle>This page is unavailable</AlertTitle>
      <AlertDescription><Link className="underline" href={path} prefetch={false}>First page</Link></AlertDescription>
    </Alert>}
    {result.mode === "ready" && <>
      {result.items.length > 0 ? <ArchiveReviewReceipts reviews={result.items} context={result.context} />
        : <p className="text-sm text-muted-foreground">{before ? "No more archive reviews." : "No saved archive reviews."}</p>}
      {(before || result.nextId) && <nav aria-label="Archive review pages" className="flex flex-wrap gap-2">
        {before && <Button asChild variant="outline"><Link href={path}>First page</Link></Button>}
        {result.nextId && <Button asChild variant="outline"><Link href={`${path}?before=${result.nextId}`} rel="next">Next page</Link></Button>}
      </nav>}
    </>}
  </main>;
}
