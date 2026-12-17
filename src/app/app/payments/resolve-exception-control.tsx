"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, CircleSlash, LoaderCircle, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { reconciliationResolutionActorHeader, reconciliationResolutionReceiptSchema, reconciliationResolutionRejectionSchema,
  type ResolveReconciliationExceptionInput } from "@/lib/validation/finance";

type Resolution = ResolveReconciliationExceptionInput["resolution"];
type Submission = { resolution: Resolution; key: string; body: string };
const actionLabels = { resolved: "Resolve", waived: "Waive", escalated: "Escalate" };
const rejectionStatuses = new Set([400, 401, 403, 404, 409, 422]);
const label = (value: string) => value.replaceAll("_", " ");

export function ResolveExceptionControl({ exceptionId, settlementId, organizationId, actorId, canReadHistory, status, disabled }: {
  exceptionId: string; settlementId: string; organizationId: string; actorId: string | null;
  canReadHistory: boolean; status: string; disabled: boolean;
}) {
  const router = useRouter();
  const inFlight = useRef(false);
  const [evidence, setEvidence] = useState("");
  const [pending, setPending] = useState<Resolution | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<Submission | null>(null);
  const [result, setResult] = useState<{ status: Resolution; batchCleared: boolean; reviewHistory: boolean } | null>(null);
  const canSend = !disabled && Boolean(actorId);
  const lockInputs = !canSend || pending !== null || unconfirmed !== null;

  async function send(submission: Submission, retry: boolean) {
    if (!canSend || !actorId || inFlight.current) return;
    inFlight.current = true;
    setPending(submission.resolution);
    setError(null);
    try {
      const response = await fetch(`/api/v1/reconciliation-exceptions/${exceptionId}/resolution`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": submission.key, [reconciliationResolutionActorHeader]: actorId },
        body: submission.body,
      });
      const body: unknown = await response.json().catch(() => null);
      const receipt = reconciliationResolutionReceiptSchema.safeParse(body);
      const terminal = submission.resolution !== "escalated";
      if (response.status === 200 && receipt.success && receipt.data.reconciliationExceptionId === exceptionId
        && receipt.data.settlementBatchId === settlementId && receipt.data.resolution === submission.resolution
        && receipt.data.status === submission.resolution && (receipt.data.resolvedAt !== null) === terminal) {
        const reviewHistory = retry && terminal;
        setUnconfirmed(null);
        setResult({ status: receipt.data.status, batchCleared: receipt.data.batchCleared, reviewHistory });
        // Refreshing the open queue removes a terminal row. Keep the recovered receipt visible for review.
        if (!reviewHistory) router.refresh();
        return;
      }
      const rejection = reconciliationResolutionRejectionSchema.safeParse(body);
      if (rejectionStatuses.has(response.status) && rejection.success) {
        setError(rejection.data.error);
        if (!retry) return;
      }
      setUnconfirmed(submission);
    } catch {
      setUnconfirmed(submission);
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  function resolve(resolution: Resolution) {
    if (lockInputs || inFlight.current) return;
    const note = evidence.trim();
    if (resolution !== "escalated" && note.length < 8) return;
    void send({
      resolution,
      key: crypto.randomUUID(),
      body: JSON.stringify({ organizationId, resolution, evidence: note.length >= 8 ? note : undefined }),
    }, false);
  }

  if (result) {
    const verb = result.status === "resolved" ? "Resolved" : result.status === "waived" ? "Waived" : "Escalated";
    return <div className="mt-4 space-y-2">
      <Alert className="border-[#abefc6] bg-[#ecfdf3] text-success"><CheckCircle2 className="h-5 w-5" /><AlertTitle>{verb}</AlertTitle><AlertDescription>{result.batchCleared ? "This was the last open exception, so the settlement left its exception state." : "The disposition was recorded."}</AlertDescription></Alert>
      {result.reviewHistory ? <div className="flex flex-wrap gap-2">
        {canReadHistory ? <Button asChild size="sm" variant="outline"><Link href={`/app/payments/settlements/${settlementId}/history`}>View settlement resolution history</Link></Button> : null}
        <Button type="button" size="sm" variant="ghost" onClick={() => router.refresh()}>Refresh exception queue</Button>
      </div> : null}
    </div>;
  }

  return <div className="mt-4 space-y-3 rounded-lg border p-4">
    <div className="flex items-center justify-between gap-2">
      <Label htmlFor={`resolution-note-${exceptionId}`} className="text-xs font-medium text-muted-foreground">Resolution note</Label>
      <Badge variant={status === "escalated" ? "warning" : "neutral"}>{label(status)}</Badge>
    </div>
    <Textarea id={`resolution-note-${exceptionId}`} rows={2} maxLength={1000} placeholder="Record the evidence or reason (required to resolve or waive)." value={evidence} disabled={lockInputs} onChange={(event) => { setEvidence(event.target.value); setError(null); }} />
    {unconfirmed ? <Alert variant="warning">
      <AlertTitle>Resolution outcome unconfirmed</AlertTitle>
      <AlertDescription>
        <p>The submitted action was to {actionLabels[unconfirmed.resolution].toLowerCase()} this exception. Retry it to recover its result.</p>
        {error ? <p>{error}</p> : null}
        <Button type="button" size="sm" variant="outline" disabled={!canSend || pending !== null} onClick={() => void send(unconfirmed, true)}>Retry the same resolution</Button>
      </AlertDescription>
    </Alert> : error ? <Alert variant="destructive"><AlertTitle>Resolution rejected</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={lockInputs || evidence.trim().length < 8} onClick={() => resolve("resolved")}>{pending === "resolved" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}Resolve</Button>
      <Button type="button" size="sm" variant="outline" disabled={lockInputs || evidence.trim().length < 8} onClick={() => resolve("waived")}>{pending === "waived" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <CircleSlash className="h-4 w-4" />}Waive</Button>
      {status !== "escalated" ? <Button type="button" size="sm" variant="ghost" disabled={lockInputs} onClick={() => resolve("escalated")}>{pending === "escalated" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <TriangleAlert className="h-4 w-4" />}Escalate</Button> : null}
    </div>
  </div>;
}
