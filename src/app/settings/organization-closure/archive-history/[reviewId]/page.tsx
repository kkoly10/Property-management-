import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/crecy/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getWorkspaceArchiveReviewReadiness } from "@/lib/data/workspace-archive-review";
import { portfolioArchiveFilename } from "@/lib/validation/workspace-archive-filename";
import { archiveReviewHistoryPath, archiveReviewReadinessPath } from "../../archive-review-card";
import { readinessCoverage, readinessSections } from "../../readiness-checks";

export default async function WorkspaceArchiveReadinessPage({ params }: { params: Promise<{ reviewId: string }> }) {
  const reviewId = queueRecordId((await params).reviewId);
  if (!reviewId) notFound();
  const result = await getWorkspaceArchiveReviewReadiness(reviewId);
  if (result.mode === "workspace_required") redirect("/app");
  if (result.mode === "missing") notFound();

  return <main className="mx-auto max-w-4xl space-y-6 gutter-5 py-8">
    <PageHeader title="Saved readiness for this archive" description={result.mode === "ready" ? result.workspaceName : undefined}
      actions={<Button asChild variant="outline"><Link href={archiveReviewHistoryPath}>Back to archive history</Link></Button>} />
    {result.mode === "mfa" && <Alert variant="info">
      <AlertTitle>Verify your authenticator</AlertTitle>
      <AlertDescription><Link className="underline" href={`/settings/security/mfa?returnTo=${encodeURIComponent(archiveReviewReadinessPath(reviewId))}`}>
        Continue to security check
      </Link></AlertDescription>
    </Alert>}
    {result.mode === "forbidden" && <Alert variant="info"><AlertTitle>Workspace ownership required</AlertTitle></Alert>}
    {result.mode === "unavailable" && <Alert variant="destructive"><AlertTitle>Saved readiness is temporarily unavailable</AlertTitle></Alert>}
    {result.mode === "ready" && <>
      <Card>
        <CardHeader><CardTitle className="break-all">{portfolioArchiveFilename(result.exportId)}</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>Readiness version {result.caseVersion} · Intake pause version {result.intakeVersion}</p>
          <p>Checked <time dateTime={result.readiness.checkedAt}>
            {new Date(result.readiness.checkedAt).toISOString().slice(0, 16).replace("T", " ")} UTC
          </time></p>
          <p className="break-all">Closure case {result.caseId}</p>
          <p className="break-all">Manifest SHA-256 <span className="font-mono">{result.manifestSha256}</span></p>
          {readinessCoverage(result.readiness.counts).missingChecks && <p>Some checks were unavailable when this review was recorded.</p>}
        </CardContent>
      </Card>
      <div className="grid gap-4 md:grid-cols-2">
        {readinessSections.map(({ title, items }) => <Card key={title}>
          <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
          <CardContent><dl className="divide-y">
            {items.map(([key, label]) => <div key={key} className="flex justify-between gap-4 py-2 text-sm">
              <dt>{label}</dt><dd className="text-right tabular-nums">
                {result.readiness.counts[key]?.toLocaleString("en-US") ?? "Not recorded"}
              </dd>
            </div>)}
          </dl></CardContent>
        </Card>)}
      </div>
    </>}
  </main>;
}
