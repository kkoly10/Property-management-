import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { getAssistedImportStage } from "@/lib/data/assisted-implementation";
import { ImportStageForm } from "./import-stage-form";

export function ImportStageCard({ organizationId, actorId, assessmentId, importJobId, stage }: {
  organizationId: string; actorId: string | null; assessmentId: string; importJobId: string;
  stage: NonNullable<Awaited<ReturnType<typeof getAssistedImportStage>>>;
}) {
  const { proof, latest, importStatus } = stage;
  const version = latest?.version ?? 0;
  const form = actorId ? { organizationId, actorId, assessmentId, importJobId, version } : null;
  const scope = `${organizationId}-${actorId}-${assessmentId}-${importJobId}-${version}`;
  const terminal = importStatus === "completed" || importStatus === "canceled";

  return (
    <Card><CardHeader><CardTitle>Pre-commit owner approval</CardTitle></CardHeader><CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">Hold this job for owner review before committing the import. Approval records the reviewed source and leaves the import ready for a separate commit.</p>
      <Link className="block text-sm underline" href={`/app/imports/${importJobId}`}>View this import and its row preview</Link>
      {latest ? (
        <p className="text-sm font-medium">
          {terminal ? (importStatus === "completed" ? "Import completed after approval" : "Staged import canceled")
            : !latest.current ? "The staged proof changed. The import is still held."
              : latest.state === "approved" ? "Owner approved this exact import" : "Waiting for owner approval"}
        </p>
      ) : null}
      {proof ? (
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt>Validation hash</dt><dd className="break-all font-mono text-xs">{proof.validationHash}</dd></div>
          <div><dt>Source checksum</dt><dd className="break-all font-mono text-xs">{proof.sourceSha256}</dd></div>
        </dl>
      ) : null}
      {form && proof && !latest?.current ? <ImportStageForm key={`hold-${scope}-${proof.proofHash}`} {...form}
        operationKey={randomUUID()} nextState="held" proofHash={proof.proofHash} /> : null}
      {form && proof && latest?.current && latest.state === "held" ? <ImportStageForm key={`approve-${scope}-${proof.proofHash}`} {...form}
        operationKey={randomUUID()} nextState="approved" proofHash={proof.proofHash} /> : null}
      {form && latest && !terminal && importStatus !== "committing" ? <ImportStageForm key={`cancel-${scope}-${latest.proofHash}`} {...form}
        operationKey={randomUUID()} nextState="canceled" proofHash={latest.proofHash} /> : null}
    </CardContent></Card>
  );
}
