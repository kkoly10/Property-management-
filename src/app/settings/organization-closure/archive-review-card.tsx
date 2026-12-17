import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { WorkspaceArchiveReview } from "@/lib/data/workspace-archive-review";
import { archiveReviewHref, portfolioArchiveFilename, workspaceClosureSettingsPath } from "@/lib/validation/workspace-archive-filename";
import { ArchiveReviewForm } from "./archive-review-form";

const errors: Record<string, string> = {
  checksum: "The checksum differs from the selected archive. Compare the manifest.json entry in its SHA256SUMS.txt file.",
  changed: "The archive or closure review changed. Check the current entries before recording another review.",
  invalid: "Choose an archive, enter its full manifest SHA-256, and confirm your review.",
};
const lookupErrors = {
  invalid: "Enter the full filename of your portfolio archive ZIP.",
  not_found: "This archive is unavailable for the current pause and review.",
  unavailable: "Archive lookup is temporarily unavailable. Try again or return to recent archives.",
};
const displayTime = (date: string) => `${new Date(date).toISOString().slice(0, 16).replace("T", " ")} UTC`;
export const archiveReviewHistoryPath = "/settings/organization-closure/archive-history";
export const archiveReviewReadinessPath = (id: string) => `${archiveReviewHistoryPath}/${id}`;

export function ArchiveReviewReceipts({ reviews, context }: Pick<WorkspaceArchiveReview, "reviews" | "context">) {
  return <ul className="divide-y rounded-md border">
    {reviews.map((receipt) => {
      const current = context && receipt.caseId === context.caseId
        && receipt.caseVersion === context.caseVersion && receipt.intakeVersion === context.intakeVersion;
      const filenameId = `archive-filename-${receipt.reviewId}`;
      return <li key={receipt.reviewId} className="space-y-1 px-3 py-2 text-sm">
        <p id={filenameId} className="break-all font-medium">{portfolioArchiveFilename(receipt.exportId)}</p>
        <p className="text-muted-foreground">
          {current ? "Current pause and review" : "Earlier pause or review"} · <time dateTime={receipt.recordedAt}>{displayTime(receipt.recordedAt)}</time>
        </p>
        <p className="break-all text-xs text-muted-foreground">Manifest SHA-256 <span className="font-mono">{receipt.manifestSha256}</span></p>
        <Link className="inline-block underline underline-offset-4" href={archiveReviewReadinessPath(receipt.reviewId)} prefetch={false} aria-describedby={filenameId}>
          View saved readiness for this archive
        </Link>
      </li>;
    })}
  </ul>;
}

export function ArchiveReviewRetry({ exportId }: { exportId?: string | null }) {
  // A GET to the same URL with a fragment can stay in the current document.
  return <form method="get" action={workspaceClosureSettingsPath} className="mt-2">
    {exportId && <input type="hidden" name="archiveFilename" value={portfolioArchiveFilename(exportId)} />}
    <Button type="submit" variant="outline" size="sm">Try archive review again</Button>
  </form>;
}

export function ArchiveReviewCard({ review, requestedExportId, error }: {
  review: WorkspaceArchiveReview; requestedExportId?: string | null; error?: string;
}) {
  const context = review.context;
  if (!context && !review.reviews.length && !error && !review.lookup) return null;
  const currentReview = review.reviews.some((receipt) => context && receipt.caseId === context.caseId
    && receipt.caseVersion === context.caseVersion && receipt.intakeVersion === context.intakeVersion);
  const available = context && review.candidates.length > 0;
  const selected = review.lookup === "found" ? review.candidates[0] : undefined;
  const selectedFilename = selected ? portfolioArchiveFilename(selected.exportId) : undefined;
  const lookupUnavailable = review.lookup === "unavailable";
  const requestedFilename = lookupUnavailable && requestedExportId ? portfolioArchiveFilename(requestedExportId) : undefined;
  const lookupError = review.lookup && review.lookup !== "found" ? lookupErrors[review.lookup] : null;

  return <Card id="archive-review">
    <CardHeader><CardTitle>Portfolio archive review</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      {error && <Alert variant="destructive">
        <AlertTitle>Archive review unavailable</AlertTitle>
        <AlertDescription>{Object.hasOwn(errors, error) ? errors[error] : "The review could not be recorded. Refresh and check your access."}</AlertDescription>
      </Alert>}
      {lookupError && <Alert variant="info"><AlertTitle>Archive lookup unavailable</AlertTitle>
        <AlertDescription>{lookupError}
          {lookupUnavailable && <ArchiveReviewRetry exportId={requestedExportId} />}
        </AlertDescription>
      </Alert>}
      {context && !available && !currentReview && !review.lookup && <p className="text-sm text-muted-foreground">
        Download a portfolio export for the current paused intake and review, then refresh the archive list.
      </p>}
      {context && available && <ArchiveReviewForm
        key={`${review.organizationId}-${context.caseId}-${context.caseVersion}-${context.intakeVersion}-${selected?.generationAuditId ?? "recent"}`}
        organizationId={review.organizationId} {...context} initialOperationId={randomUUID()}
        initialGenerationAuditId={selected?.generationAuditId} archiveFilename={selectedFilename}
        archives={review.candidates.map((candidate) => ({
          generationAuditId: candidate.generationAuditId,
          label: `${portfolioArchiveFilename(candidate.exportId)} · ${displayTime(candidate.generatedAt)} · ${candidate.recordCount} records · ${candidate.originalCount} originals`,
        }))} />}
      {context && <form method="get" action={archiveReviewHref()} className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 grow space-y-1">
          <Label htmlFor="archive-review-filename">Archive filename</Label>
          <Input id="archive-review-filename" name="archiveFilename" defaultValue={selectedFilename ?? requestedFilename}
            placeholder="crecy-portfolio-….zip" maxLength={80} required autoComplete="off" spellCheck={false} />
        </div>
        <Button type="submit" variant="outline">Find archive</Button>
      </form>}
      {review.lookup && <Link href={archiveReviewHref()} prefetch={false} className="text-sm underline">Return to recent archives</Link>}
      {context && !review.lookup && <form method="get" action={archiveReviewHref()}>
        <Button type="submit" variant="ghost" size="sm">Refresh archive list</Button>
      </form>}
      {review.reviews.length > 0 && <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p className="font-medium">Saved archive reviews</p>
          <Link className="underline underline-offset-4" href={archiveReviewHistoryPath}>View archive review history</Link>
        </div>
        <ArchiveReviewReceipts reviews={review.reviews} context={context} />
      </div>}
    </CardContent>
  </Card>;
}
