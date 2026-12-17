"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { saveWorkspaceArchiveReviewAction } from "./archive-review-action";

type ArchiveOption = { generationAuditId: string; label: string };

export function ArchiveReviewForm({ organizationId, caseId, caseVersion, intakeVersion, initialOperationId, archives,
  initialGenerationAuditId, archiveFilename }: {
  organizationId: string;
  caseId: string;
  caseVersion: number;
  intakeVersion: number;
  initialOperationId: string;
  archives: ArchiveOption[];
  initialGenerationAuditId?: string;
  archiveFilename?: string;
}) {
  const [operationId] = useState(initialOperationId);
  const [archive, setArchive] = useState(() => archives.find((option) => option.generationAuditId === initialGenerationAuditId));
  const [checksum, setChecksum] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [state, submit, pending] = useActionState(saveWorkspaceArchiveReviewAction, { retry: false });
  const options = state.retry && archive ? [archive] : archives;
  const selectedId = options.find((option) => option.generationAuditId === archive?.generationAuditId)?.generationAuditId ?? "";

  return <form action={submit} className="space-y-4">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="caseId" value={caseId} />
    <input type="hidden" name="caseVersion" value={caseVersion} />
    <input type="hidden" name="intakeVersion" value={intakeVersion} />
    <input type="hidden" name="operationId" value={operationId} />
    {archiveFilename ? <input type="hidden" name="archiveFilename" value={archiveFilename} /> : null}
    {state.retry ? <>
      <input type="hidden" name="generationAuditId" value={selectedId} />
      <input type="hidden" name="manifestSha256" value={checksum} />
      <input type="hidden" name="confirmed" value={confirmed ? "on" : ""} />
    </> : null}
    {/* Keep the submitted values visible when React resets the editable form after an action. */}
    <fieldset key={state.retry ? "retry" : "review"} disabled={pending || state.retry} className="min-w-0 space-y-4">
      <div className="space-y-2">
        <Label htmlFor="archive-review-generation">Archive</Label>
        <NativeSelect id="archive-review-generation" name="generationAuditId" className="min-w-0" value={selectedId}
          onChange={(event) => setArchive(archives.find((option) => option.generationAuditId === event.target.value))} required>
          <option value="" disabled>Select your downloaded archive</option>
          {options.map(({ generationAuditId, label }) => <option value={generationAuditId} key={generationAuditId}>{label}</option>)}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="archive-review-checksum">Manifest SHA-256</Label>
        <Input id="archive-review-checksum" name="manifestSha256" aria-describedby="archive-review-checksum-help"
          className="font-mono" autoComplete="off" spellCheck={false} maxLength={64} pattern="[0-9A-Fa-f]{64}"
          value={checksum} onChange={(event) => setChecksum(event.target.value)} required />
        <p id="archive-review-checksum-help" className="text-sm text-muted-foreground">
          Use the checksum listed for manifest.json in the archive’s SHA256SUMS.txt file.
        </p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirmed" required className="mt-1" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I reviewed this archive and checked its manifest checksum for the current closure review.
      </label>
    </fieldset>
    {state.retry ? <p role="alert" className="text-sm text-destructive">
      The review could not be confirmed. Retry the same archive and checksum, or refresh the archive list to check whether it was recorded.
    </p> : null}
    <Button type="submit" variant="outline" disabled={pending}>
      {pending ? "Recording archive review…" : state.retry ? "Retry the same archive review" : "Record archive review"}
    </Button>
  </form>;
}
