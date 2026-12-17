"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Calculator, CheckCircle2, FileLock2, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { OperatorOwnerStatementContext, OwnerStatementLine } from "@/lib/data/owner-statements";
import { ownerRemittanceHistoryPath } from "@/lib/owner-statements/remittance-history";
import { paymentReviewActorHeader } from "@/lib/validation/finance";
import { matchingOwnerStatementReceipt, ownerPayableBelowRemittedCode, ownerStatementDraftVersionSchema, ownerStatementRejectedCode,
  type OwnerStatementDraftInput, type OwnerStatementDraftVersion } from "@/lib/validation/owner-statements";

type Draft = {
  periodStart: string;
  periodEnd: string;
  currencyCode: string;
  incomeMinor: number;
  expenseMinor: number;
  managementFeeMinor: number;
  netOwnerPositionMinor: number;
  sourceEntryCount: number;
  sourceTransactionCount: number;
  ledgerCutoffPostedAt: string | null;
  lines: OwnerStatementLine[];
  sha256Hex: string;
  finalizedVersion: OwnerStatementDraftVersion;
};

type StatementReview = { actorId: string; context: OwnerStatementDraftInput; key: string; draft: Draft };
type PreparationError = { kind: "general" | "payable" | "unconfirmed"; message: string };

const unconfirmedMessage = "The finalization outcome could not be confirmed. Retry the same finalization to recover its result.";

const money = (amountMinor: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);

export function OwnerStatementPreparation({
  owner,
  actorId,
  defaultPeriodStart,
  defaultPeriodEnd,
  disabled,
}: {
  owner: OperatorOwnerStatementContext;
  actorId: string | null;
  defaultPeriodStart: string;
  defaultPeriodEnd: string;
  disabled: boolean;
}) {
  const router = useRouter();
  const [periodStart, setPeriodStart] = useState(defaultPeriodStart);
  const [periodEnd, setPeriodEnd] = useState(defaultPeriodEnd);
  const [review, setReview] = useState<StatementReview | null>(null);
  const [correctionReason, setCorrectionReason] = useState("");
  const [busy, setBusy] = useState<"calculate" | "finalize" | null>(null);
  const [error, setError] = useState<PreparationError | null>(null);
  const [success, setSuccess] = useState<{ id: string; version: number } | null>(null);
  const [confirmationPending, setConfirmationPending] = useState(false);
  const submittedBody = useRef<string | null>(null);
  const sending = useRef(false);

  const context = {
    organizationId: owner.organizationId,
    accountingBookId: owner.accountingBookId,
    ownerEntityId: owner.ownerEntityId,
    propertyId: owner.propertyId,
    periodStart,
    periodEnd,
  };
  const draft = review?.draft;
  const finalizedVersion = draft?.finalizedVersion;
  const alreadyFinalized = finalizedVersion?.matchesCalculation === true;
  const correction = finalizedVersion?.matchesCalculation === false;
  const blockedCorrection = error?.kind === "payable" && correction;
  const canEdit = !disabled && !!actorId && busy === null && !confirmationPending;
  const sameReview = !!review && review.actorId === actorId && review.context.organizationId === owner.organizationId
    && review.context.accountingBookId === owner.accountingBookId && review.context.ownerEntityId === owner.ownerEntityId
    && review.context.propertyId === owner.propertyId;
  const canFinalize = !disabled && busy === null && sameReview && !alreadyFinalized && !success
    && (!correction || correctionReason.trim().length >= 3);

  async function calculate(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || !actorId || sending.current) return;
    sending.current = true;
    setBusy("calculate");
    setReview(null);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch("/api/v1/owner-statements/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(context),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError({ kind: "general", message: body.error ?? "The statement could not be calculated." });
        return;
      }
      const version = ownerStatementDraftVersionSchema.safeParse(body?.finalizedVersion);
      if (!version.success) {
        setError({ kind: "general", message: "The finalized version for this period could not be checked. Recalculate to try again." });
        return;
      }
      setReview({ actorId, context, key: crypto.randomUUID(), draft: { ...body as Draft, finalizedVersion: version.data } });
      setCorrectionReason("");
    } catch {
      setError({ kind: "general", message: "The statement service could not be reached. Try again." });
    } finally {
      sending.current = false;
      setBusy(null);
    }
  }

  async function finalize() {
    if (!review || !canFinalize || sending.current) return;
    const { actorId, context, key, draft } = review;
    submittedBody.current ??= JSON.stringify({ ...context, expectedCalculationHash: draft.sha256Hex,
      correctionReason: correction ? correctionReason : undefined });
    sending.current = true;
    setBusy("finalize");
    setError(null);
    function requireRetry(message = unconfirmedMessage) {
      setConfirmationPending(true);
      setError({ kind: "unconfirmed", message });
    }
    try {
      const response = await fetch("/api/v1/owner-statements/finalize", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key, [paymentReviewActorHeader]: actorId },
        body: submittedBody.current,
      });
      const body = await response.json();
      const receipt = response.status === 201 ? matchingOwnerStatementReceipt(body, draft.sha256Hex) : null;
      if (receipt?.currencyCode === draft.currencyCode) {
        submittedBody.current = null;
        setConfirmationPending(false);
        setSuccess({ id: receipt.statementSnapshotId, version: receipt.versionNumber });
        router.refresh();
        return;
      }
      const payable = response.status === 409 && body?.code === ownerPayableBelowRemittedCode;
      const scopeChanged = response.status === 409 && body?.code === "REVIEW_SCOPE_CHANGED";
      const rejected = [400, 401, 403, 404, 409, 422].includes(response.status) && body?.code === ownerStatementRejectedCode;
      if ((payable || scopeChanged || rejected) && typeof body?.error === "string") {
        if (confirmationPending) requireRetry(body.error);
        else {
          submittedBody.current = null;
          setError({ kind: payable ? "payable" : "general", message: body.error });
        }
        return;
      }
      requireRetry();
    } catch {
      requireRetry();
    } finally {
      sending.current = false;
      setBusy(null);
    }
  }

  return <>
    <div><p className="text-sm text-muted-foreground">Statement preparation</p><h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">{owner.ownerName}</h1><p className="mt-2 text-sm text-muted-foreground">{owner.propertyName} · {owner.currencyCode} accounting book</p></div>
    {!disabled && !actorId ? <Alert variant="warning">
      <AlertTitle>Account verification unavailable</AlertTitle>
      <AlertDescription>Refresh this page or sign in again to prepare a statement.</AlertDescription>
    </Alert> : null}
    {error ? <Alert variant="destructive">
      <AlertTitle>{error.kind === "unconfirmed" ? "Finalization could not be confirmed"
        : blockedCorrection ? "Correction blocked by recorded remittances" : "Statement not ready"}</AlertTitle>
      <AlertDescription>
        <p>{error.message}</p>
        {blockedCorrection ? <Link className="font-medium underline" href={ownerRemittanceHistoryPath(owner.ownerEntityId, owner.propertyId)}>
          Review recorded remittances
        </Link> : null}
      </AlertDescription>
    </Alert> : null}
    {success ? <Alert variant="info"><CheckCircle2 className="h-5 w-5" /><AlertTitle>Statement finalized</AlertTitle><AlertDescription>Immutable version {success.version} was created with reference {success.id}.</AlertDescription></Alert> : null}
    <div className="grid gap-6 xl:grid-cols-[minmax(320px,.7fr)_minmax(0,1.3fr)]">
      <Card><CardHeader><CardTitle>Ledger period</CardTitle><CardDescription>Only posted entries inside this inclusive period are used.</CardDescription></CardHeader><CardContent><form className="space-y-4" onSubmit={calculate}><div className="space-y-2"><Label htmlFor="period-start">Period start</Label><Input id="period-start" type="date" value={periodStart} onChange={(event) => { setPeriodStart(event.target.value); setReview(null); setError(null); }} required disabled={!canEdit} /></div><div className="space-y-2"><Label htmlFor="period-end">Period end</Label><Input id="period-end" type="date" value={periodEnd} onChange={(event) => { setPeriodEnd(event.target.value); setReview(null); setError(null); }} required disabled={!canEdit} /></div><Button className="w-full" type="submit" disabled={!canEdit}>{busy === "calculate" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Calculator className="h-4 w-4" />}Recalculate</Button></form>{owner.latestStatement ? <div className="mt-5 rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground"><p>Latest finalized period: {owner.latestStatement.periodStart} – {owner.latestStatement.periodEnd}</p><p className="mt-1">Version {owner.latestStatement.versionNumber} · {money(owner.latestStatement.netOwnerPositionMinor, owner.currencyCode)}</p></div> : null}</CardContent></Card>
      <Card><CardHeader className="border-b"><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle>Calculated statement</CardTitle><CardDescription>Review the totals and account-level source drill-down before finalizing.</CardDescription></div>{draft ? <Badge variant="success">Hash verified</Badge> : null}</div></CardHeader><CardContent className="p-5">{draft ? <div className="space-y-6"><section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Statement totals"><div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Income</p><p className="mt-1 font-mono font-semibold">{money(draft.incomeMinor, draft.currencyCode)}</p></div><div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Expenses</p><p className="mt-1 font-mono font-semibold">{money(draft.expenseMinor, draft.currencyCode)}</p></div><div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Management fees</p><p className="mt-1 font-mono font-semibold">{money(draft.managementFeeMinor, draft.currencyCode)}</p></div><div className="rounded-lg border border-primary/30 bg-primary/5 p-3"><p className="text-xs text-muted-foreground">Net owner position</p><p className="mt-1 font-mono font-semibold">{money(draft.netOwnerPositionMinor, draft.currencyCode)}</p></div></section><div className="overflow-hidden rounded-lg border"><div className="hidden grid-cols-[5rem_minmax(0,1fr)_auto] gap-3 border-b bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground sm:grid"><span>Account</span><span>Description</span><span>Owner amount</span></div>{draft.lines.length ? draft.lines.map((line) => <div key={line.accountCode} className="grid gap-2 border-b px-4 py-3 text-sm last:border-0 sm:grid-cols-[5rem_minmax(0,1fr)_auto] sm:gap-3"><span className="font-mono text-xs text-muted-foreground sm:text-foreground">{line.accountCode}</span><span className="font-medium sm:font-normal">{line.accountName}<span className="ml-2 text-xs font-normal text-muted-foreground">{line.transactionCount} {line.transactionCount === 1 ? "transaction" : "transactions"}</span></span><span className="flex items-center justify-between gap-3 border-t pt-2 font-mono font-semibold sm:block sm:border-0 sm:pt-0"><span className="font-sans text-xs font-medium text-muted-foreground sm:sr-only">Owner amount</span>{money(line.amountMinor, draft.currencyCode)}</span></div>) : <p className="p-5 text-sm text-muted-foreground">No revenue or expense lines were posted in this period.</p>}</div><div className="text-xs text-muted-foreground"><p>{draft.sourceEntryCount} source entries across {draft.sourceTransactionCount} posted transactions.</p><p className="mt-1 truncate font-mono">SHA-256 {draft.sha256Hex}</p></div>
        {finalizedVersion ? <Alert variant="info">
          <AlertTitle>{alreadyFinalized ? "This calculation is already finalized" : `Correcting version ${finalizedVersion.versionNumber} for this period`}</AlertTitle>
          <AlertDescription><a className="font-medium underline" href={`/api/v1/owner-statements/${finalizedVersion.statementSnapshotId}/export`}>
            Download finalized version {finalizedVersion.versionNumber} CSV
          </a></AlertDescription>
        </Alert> : null}
        {correction ? <div className="space-y-2">
          <Label htmlFor="correction-reason">Correction reason</Label>
          <Textarea id="correction-reason" value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)}
            placeholder="Explain the ledger change that requires a new statement version." minLength={3} maxLength={500} required disabled={!canEdit} />
        </div> : null}
        {!alreadyFinalized ? <>
          <Alert variant="info"><FileLock2 className="h-4 w-4" /><AlertTitle>Finalization is permanent</AlertTitle>
            <AlertDescription>The snapshot cannot be edited. A later ledger change requires a new corrective version.</AlertDescription>
          </Alert>
          <Button className="w-full" onClick={finalize} disabled={!canFinalize}>
            {busy === "finalize" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <FileLock2 className="h-4 w-4" />}
            {confirmationPending ? "Retry the same finalization" : "Finalize immutable snapshot"}
          </Button>
        </> : null}
      </div> : <div className="flex min-h-72 flex-col items-center justify-center text-center"><Calculator className="h-10 w-10 text-muted-foreground/50" /><p className="mt-4 font-medium">Choose a period and calculate</p><p className="mt-2 max-w-sm text-sm text-muted-foreground">The draft hash will change if any posted ledger entry or effective ownership allocation changes.</p></div>}</CardContent></Card>
    </div>
  </>;
}
