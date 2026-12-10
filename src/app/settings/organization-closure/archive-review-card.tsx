import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { WorkspaceArchiveReview } from "@/lib/data/workspace-archive-review";
import { saveWorkspaceArchiveReviewAction } from "./archive-review-action";

const errors: Record<string, string> = {
  checksum: "The checksum differs from the selected archive. Compare the manifest.json entry in its SHA256SUMS.txt file.",
  changed: "The archive or closure review changed. Check the current entries before recording another review.",
  invalid: "Choose an archive, enter its full manifest SHA-256, and confirm your review.",
};
const filename = (id: string) => `crecy-portfolio-${id}.zip`;
const displayTime = (date: string) => `${new Date(date).toISOString().slice(0, 16).replace("T", " ")} UTC`;
export const archiveReviewHistoryPath = "/settings/organization-closure/archive-history";

export function ArchiveReviewReceipts({ reviews, context }: Pick<WorkspaceArchiveReview, "reviews" | "context">) {
  return <ul className="divide-y rounded-md border">
    {reviews.map((receipt) => {
      const current = context && receipt.caseId === context.caseId
        && receipt.caseVersion === context.caseVersion && receipt.intakeVersion === context.intakeVersion;
      return <li key={receipt.reviewId} className="space-y-1 px-3 py-2 text-sm">
        <p className="break-all font-medium">{filename(receipt.exportId)}</p>
        <p className="text-muted-foreground">
          {current ? "Current pause and review" : "Earlier pause or review"} · <time dateTime={receipt.recordedAt}>{displayTime(receipt.recordedAt)}</time>
        </p>
        <p className="break-all text-xs text-muted-foreground">Manifest SHA-256 <span className="font-mono">{receipt.manifestSha256}</span></p>
      </li>;
    })}
  </ul>;
}

export function ArchiveReviewCard({ review, error }: { review: WorkspaceArchiveReview; error?: string }) {
  const context = review.context;
  if (!context && !review.reviews.length && !error) return null;
  const currentReview = review.reviews.some((receipt) => context && receipt.caseId === context.caseId
    && receipt.caseVersion === context.caseVersion && receipt.intakeVersion === context.intakeVersion);
  const available = context && review.candidates.length > 0;

  return <Card id="archive-review">
    <CardHeader><CardTitle>Portfolio archive review</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      {error && <Alert variant="destructive">
        <AlertTitle>Archive review unavailable</AlertTitle>
        <AlertDescription>{Object.hasOwn(errors, error) ? errors[error] : "The review could not be recorded. Refresh and check your access."}</AlertDescription>
      </Alert>}
      {context && !available && !currentReview && <p className="text-sm text-muted-foreground">
        Download a portfolio export for the current paused intake and review, then refresh the archive list.
      </p>}
      {context && available && <form action={saveWorkspaceArchiveReviewAction} className="space-y-4">
        <input type="hidden" name="organizationId" value={review.organizationId} />
        <input type="hidden" name="caseId" value={context.caseId} />
        <input type="hidden" name="caseVersion" value={context.caseVersion} />
        <input type="hidden" name="intakeVersion" value={context.intakeVersion} />
        <input type="hidden" name="operationId" value={randomUUID()} />
        <div className="space-y-2">
          <Label htmlFor="archive-review-generation">Archive</Label>
          <NativeSelect id="archive-review-generation" name="generationAuditId" className="min-w-0" defaultValue="" required>
            <option value="" disabled>Select your downloaded archive</option>
            {review.candidates.map((candidate) => <option value={candidate.generationAuditId} key={candidate.generationAuditId}>
              {filename(candidate.exportId)} · {displayTime(candidate.generatedAt)} · {candidate.recordCount} records · {candidate.originalCount} originals
            </option>)}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="archive-review-checksum">Manifest SHA-256</Label>
          <Input id="archive-review-checksum" name="manifestSha256" aria-describedby="archive-review-checksum-help"
            className="font-mono" autoComplete="off" spellCheck={false} maxLength={64} pattern="[0-9A-Fa-f]{64}" required />
          <p id="archive-review-checksum-help" className="text-sm text-muted-foreground">
            Use the checksum listed for manifest.json in the archive’s SHA256SUMS.txt file.
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input name="confirmed" type="checkbox" required className="mt-1" />
          I reviewed this archive and checked its manifest checksum for the current closure review.
        </label>
        <Button type="submit" variant="outline">Record archive review</Button>
      </form>}
      {context && <form method="get" action="/settings/organization-closure#archive-review">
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
