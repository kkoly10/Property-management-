"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, CircleX, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import {
  ownerApprovalExpectedActorHeader, ownerApprovalOperationReceiptHeader, ownerApprovalRejection, ownerApprovalRejectionHeader,
  readOwnerApprovalDecisionReceipt, type OwnerApprovalDecisionReceipt,
} from "@/lib/validation/owner-approval-recovery";
import { ownerApprovalCopy, ownerApprovalError, ownerApprovalStatus } from "../approval-copy";

type Decision = "approved" | "rejected";
type DecisionAttempt = {
  approvalRequestId: string;
  workOrderId: string;
  actorId: string;
  decision: Decision;
  expectedVersion: number;
  key: string;
  body: string;
};

export function OwnerApprovalForm({ approvalRequestId, workOrderId, actorId, version, disabled, locale = "en-US" }: {
  approvalRequestId: string;
  workOrderId: string;
  actorId: string | null;
  version: number;
  disabled: boolean;
  locale?: AuthEntryLocale;
}) {
  const router = useRouter();
  const copy = ownerApprovalCopy[locale];
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OwnerApprovalDecisionReceipt | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<DecisionAttempt | null>(null);
  // A decision is sent only after a second, explicit tap: Approve and Reject sit side by side on a
  // phone, and a recorded decision cannot be taken back from this screen.
  const [confirming, setConfirming] = useState<Decision | null>(null);
  const inFlight = useRef(false);
  const mayDecide = !disabled && actorId !== null;
  const retryContextMatches = unconfirmed === null || (unconfirmed.actorId === actorId
    && unconfirmed.approvalRequestId === approvalRequestId && unconfirmed.workOrderId === workOrderId);

  async function sendDecision(attempt: DecisionAttempt, retry: boolean) {
    if (!mayDecide || !retryContextMatches || inFlight.current) return;
    inFlight.current = true;
    setPending(attempt.decision);
    setError(null);
    try {
      const response = await fetch(`/api/v1/owner-approvals/${attempt.approvalRequestId}/decision`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": attempt.key,
          [ownerApprovalExpectedActorHeader]: attempt.actorId,
        },
        body: attempt.body,
      });
      const body: unknown = await response.json().catch(() => null);
      if (response.status === 200 && response.headers.get(ownerApprovalOperationReceiptHeader) === attempt.key) {
        const receipt = readOwnerApprovalDecisionReceipt(body, attempt);
        if (receipt) {
          setResult(receipt);
          setUnconfirmed(null);
          router.refresh();
          return;
        }
      } else if (response.status >= 400 && response.status < 500 && response.headers.get(ownerApprovalRejectionHeader) === "true") {
        const refusal = ownerApprovalRejection.safeParse(body);
        if (refusal.success) {
          // A refusal on retry cannot establish whether the first response was already committed.
          setError(refusal.data.error);
          if (!retry) return;
        }
      }
      setUnconfirmed(attempt);
    } catch {
      setUnconfirmed(attempt);
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  function decide(decision: Decision) {
    setConfirming(null);
    if (!actorId || unconfirmed) return;
    const body = JSON.stringify({ decision, reason: reason.trim() || undefined, expectedVersion: version });
    return sendDecision({ approvalRequestId, workOrderId, actorId, decision, expectedVersion: version, key: crypto.randomUUID(), body }, false);
  }

  if (result) {
    return (
      <Alert variant="success">
        <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
        <AlertTitle>{copy.recorded}</AlertTitle>
        <AlertDescription>
          {copy.result(ownerApprovalStatus(result.decision, locale), ownerApprovalStatus(result.workOrderApprovalStatus, locale))}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-4">
      {unconfirmed ? (
        <Alert variant="warning">
          <AlertTitle>{copy.unconfirmed}</AlertTitle>
          <AlertDescription>
            <p>{copy.unconfirmedDetail}</p>
            {error ? <p>{ownerApprovalError(error, locale)}</p> : null}
            {!retryContextMatches ? <p>{copy.accountChanged}</p> : null}
            <Link
              href={portalHref(`/owner/approvals/${unconfirmed.approvalRequestId}`, locale)}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold underline"
            >{copy.checkDecision}</Link>
          </AlertDescription>
        </Alert>
      ) : error ? (
        <Alert variant="destructive">
          <AlertTitle>{copy.failed}</AlertTitle>
          <AlertDescription>{ownerApprovalError(error, locale)}</AlertDescription>
        </Alert>
      ) : null}
      {!disabled && !actorId && !unconfirmed ? <p role="status" className="text-sm text-muted-foreground">{copy.verifySession}</p> : null}
      <div className="space-y-2">
        <Label htmlFor="approval-reason">{copy.comment}</Label>
        <Textarea
          id="approval-reason"
          minLength={3}
          maxLength={1000}
          placeholder={copy.commentHint}
          value={reason}
          disabled={!mayDecide || pending !== null}
          readOnly={unconfirmed !== null || confirming !== null}
          onChange={(event) => {
            if (unconfirmed || confirming) return;
            setReason(event.target.value);
            setError(null);
          }}
        />
      </div>
      {confirming && !unconfirmed ? (
        <Alert variant={confirming === "approved" ? "info" : "warning"}>
          <AlertTitle>{confirming === "approved" ? copy.confirmApproveTitle : copy.confirmRejectTitle}</AlertTitle>
          <AlertDescription>{copy.confirmDetail}</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {unconfirmed ? (
          <Button size="lg" disabled={!mayDecide || !retryContextMatches || pending !== null} onClick={() => sendDecision(unconfirmed, true)}>
            {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
            {copy.retryDecision}
          </Button>
        ) : confirming ? <>
          <Button size="lg" variant={confirming === "approved" ? "default" : "destructive"} disabled={!mayDecide || pending !== null
            || (confirming === "rejected" && reason.trim().length < 3)} onClick={() => decide(confirming)}>
            {confirming === "approved" ? <CheckCircle2 aria-hidden="true" className="h-4 w-4" /> : <CircleX aria-hidden="true" className="h-4 w-4" />}
            {confirming === "approved" ? copy.confirmApprove : copy.confirmReject}
          </Button>
          <Button size="lg" variant="outline" disabled={pending !== null} onClick={() => setConfirming(null)}>{copy.goBack}</Button>
        </> : <>
          <Button size="lg" disabled={!mayDecide || pending !== null} onClick={() => setConfirming("approved")}>
            {pending === "approved" ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <CheckCircle2 aria-hidden="true" className="h-4 w-4" />}
            {copy.approve}
          </Button>
          <Button size="lg" variant="destructive" disabled={!mayDecide || pending !== null || reason.trim().length < 3} onClick={() => setConfirming("rejected")}>
            {pending === "rejected" ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <CircleX aria-hidden="true" className="h-4 w-4" />}
            {copy.reject}
          </Button>
        </>}
      </div>
    </div>
  );
}
