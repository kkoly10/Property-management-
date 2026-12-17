"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, ReceiptText, ShieldAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { OperatorOwnerStatementContext, OwnerRemittanceStatement } from "@/lib/data/owner-statements";
import { ownerRemittanceHistoryPath } from "@/lib/owner-statements/remittance-history";
import { ownerRemittanceActorHeader, ownerRemittanceReceiptSchema, ownerRemittanceRejectionSchema } from "@/lib/validation/owner-remittances";

const money = (amountMinor: number, currency: string) => new Intl.NumberFormat(
  "en-US",
  { style: "currency", currency },
).format(amountMinor / 100);

type RemittanceAttempt = {
  actorId: string; organizationId: string; ownerEntityId: string; propertyId: string; accountingBookId: string;
  statementSnapshotId: string; currencyCode: string; amountMinor: number; paidOn: string; body: string; key: string;
};
const rejectionStatuses = new Set([400, 401, 403, 404, 409, 422]);

function parseMoneyToMinor(value: string) {
  const normalized = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function OwnerRemittanceForm({
  owner,
  actorId,
  statement,
  disabled,
}: {
  owner: OperatorOwnerStatementContext;
  actorId: string | null;
  statement: OwnerRemittanceStatement | null;
  disabled: boolean;
}) {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [externalReference, setExternalReference] = useState("");
  const [evidenceDocumentId, setEvidenceDocumentId] = useState(owner.evidenceDocuments[0]?.documentId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ reference: string; receiptId: string; attempt: RemittanceAttempt } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<RemittanceAttempt | null>(null);
  const inFlight = useRef(false);
  const amountMinor = parseMoneyToMinor(amount);
  const unavailable = disabled || !actorId || !statement || statement.availableToRemitMinor <= 0 || owner.evidenceDocuments.length === 0;
  const inputsDisabled = unavailable || busy || unconfirmed !== null;
  const history = (receipt?: string) => ownerRemittanceHistoryPath(owner.ownerEntityId, owner.propertyId, { receipt });
  const sameReview = (attempt: RemittanceAttempt) => attempt.actorId === actorId && attempt.organizationId === owner.organizationId
    && attempt.ownerEntityId === owner.ownerEntityId && attempt.propertyId === owner.propertyId && attempt.accountingBookId === owner.accountingBookId
    && attempt.statementSnapshotId === statement?.statementSnapshotId && attempt.currencyCode === owner.currencyCode;
  const visibleSuccess = success && sameReview(success.attempt) ? success : null;

  async function send(attempt: RemittanceAttempt, retry: boolean) {
    if (disabled || inFlight.current || !sameReview(attempt)) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch("/api/v1/owner-remittances", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": attempt.key, [ownerRemittanceActorHeader]: attempt.actorId },
        body: attempt.body,
      });
      const payload: unknown = await response.json().catch(() => null);
      const receipt = ownerRemittanceReceiptSchema.safeParse(payload);
      if (response.status === 201 && receipt.success && receipt.data.statementSnapshotId === attempt.statementSnapshotId
        && receipt.data.amountMinor === attempt.amountMinor && receipt.data.currencyCode === attempt.currencyCode
        && receipt.data.paidOn === attempt.paidOn) {
        setSuccess({ reference: receipt.data.publicReference, receiptId: receipt.data.remittanceId, attempt });
        setUnconfirmed(null);
        setAmount("");
        setExternalReference("");
        router.refresh();
        return;
      }
      const rejection = ownerRemittanceRejectionSchema.safeParse(payload);
      if (rejection.success && rejectionStatuses.has(response.status)) {
        setError(rejection.data.error);
        if (!retry) return;
      }
      setUnconfirmed(attempt);
    } catch {
      setUnconfirmed(attempt);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (unavailable || !actorId || busy || unconfirmed) return;
    if (!statement || amountMinor === null) {
      setError("Enter a positive amount with no more than two decimal places.");
      return;
    }
    if (amountMinor > statement.availableToRemitMinor) {
      setError(`The maximum available amount is ${money(statement.availableToRemitMinor, owner.currencyCode)}.`);
      return;
    }
    const body = JSON.stringify({
      organizationId: owner.organizationId,
      ownerEntityId: owner.ownerEntityId,
      propertyId: owner.propertyId,
      statementSnapshotId: statement.statementSnapshotId,
      amountMinor,
      currencyCode: owner.currencyCode,
      paidOn,
      externalReference: externalReference.trim(),
      evidenceDocumentId,
    });
    await send({ actorId, organizationId: owner.organizationId, ownerEntityId: owner.ownerEntityId,
      propertyId: owner.propertyId, accountingBookId: owner.accountingBookId, statementSnapshotId: statement.statementSnapshotId,
      amountMinor, currencyCode: owner.currencyCode, paidOn, body, key: crypto.randomUUID() }, false);
  }

  return <Card>
    <CardHeader>
      <CardTitle>Record an external remittance</CardTitle>
      <CardDescription>Reconcile an external payment already made to this owner against the selected statement.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Total owner payable</p><p className="mt-1 font-mono font-semibold">{money(owner.ownerPayableMinor, owner.currencyCode)}</p></div>
        <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Selected statement</p><p className="mt-1 font-semibold">{statement ? `${statement.periodStart} – ${statement.periodEnd} · v${statement.versionNumber}` : "None"}</p></div>
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-3"><p className="text-xs text-muted-foreground">Available on selected statement</p><p className="mt-1 font-mono font-semibold">{money(statement?.availableToRemitMinor ?? 0, owner.currencyCode)}</p></div>
      </div>
      {!statement ? <Alert variant="info"><ShieldAlert className="h-5 w-5" /><AlertTitle>Finalize a statement first</AlertTitle><AlertDescription>A remittance can be linked after an immutable statement exists.</AlertDescription></Alert> : null}
      {statement && owner.evidenceDocuments.length === 0 ? <Alert variant="warning"><ShieldAlert className="h-5 w-5" /><AlertTitle>Evidence required</AlertTitle><AlertDescription>Upload a scanned-clean document with type “owner remittance evidence” before recording funds.</AlertDescription></Alert> : null}
      {error && !unconfirmed ? <Alert variant="destructive"><AlertTitle>Remittance not recorded</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {unconfirmed ? <Alert variant="warning"><ShieldAlert className="h-5 w-5" /><AlertTitle>Remittance could not be confirmed</AlertTitle><AlertDescription>
        <p>{sameReview(unconfirmed) && !disabled ? `Retry the original ${money(unconfirmed.amountMinor, unconfirmed.currencyCode)} request to recover its result.`
          : "Reopen the original statement with the same verified account and workspace to review its remittance history."}</p>
        {error ? <p>{error}</p> : null}
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button size="sm" type="button" variant="outline" disabled={disabled || busy || !sameReview(unconfirmed)} onClick={() => send(unconfirmed, true)}>Retry the same remittance</Button>
          {sameReview(unconfirmed) ? <Link href={history()} className="font-medium underline">Review remittance history</Link> : null}
        </div>
      </AlertDescription></Alert> : null}
      {visibleSuccess ? <Alert variant="info"><CheckCircle2 className="h-5 w-5" /><AlertTitle>External remittance recorded</AlertTitle><AlertDescription>
        <p>{money(visibleSuccess.attempt.amountMinor, visibleSuccess.attempt.currencyCode)} was reconciled under {visibleSuccess.reference}.</p>
        <Link href={history(visibleSuccess.receiptId)} className="font-medium underline">View recorded remittance</Link>
      </AlertDescription></Alert> : null}
      <form className="grid gap-4 md:grid-cols-2" onSubmit={submit}>
        <div className="space-y-2"><Label htmlFor="remittance-amount">Amount ({owner.currencyCode})</Label><Input id="remittance-amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.target.value)} required disabled={inputsDisabled} /></div>
        <div className="space-y-2"><Label htmlFor="remittance-paid-on">Paid date</Label><Input id="remittance-paid-on" type="date" max={new Date().toISOString().slice(0, 10)} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} required disabled={inputsDisabled} /></div>
        <div className="space-y-2"><Label htmlFor="remittance-reference">External reference</Label><Input id="remittance-reference" value={externalReference} onChange={(event) => setExternalReference(event.target.value)} maxLength={200} placeholder="ACH or check reference" required={owner.settlementOnly} disabled={inputsDisabled} /></div>
        <div className="space-y-2"><Label htmlFor="remittance-evidence">Payment evidence</Label><NativeSelect id="remittance-evidence" value={evidenceDocumentId} onChange={(event) => setEvidenceDocumentId(event.target.value)} required disabled={inputsDisabled}>{owner.evidenceDocuments.map((document) => <option key={document.documentId} value={document.documentId}>{document.title} · {document.originalFilename}</option>)}</NativeSelect></div>
        <Button className="md:col-span-2" type="submit" disabled={inputsDisabled || amountMinor === null || amountMinor > (statement?.availableToRemitMinor ?? 0)}>{busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />}Record funds paid outside Crecy</Button>
      </form>
      {owner.remittances.length ? <div className="overflow-hidden rounded-lg border"><div className="hidden grid-cols-[minmax(0,1fr)_auto] gap-3 border-b bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground sm:grid"><span>Recent remittance</span><span>Amount</span></div>{owner.remittances.map((remittance) => <div key={remittance.remittanceId} className="grid gap-2 border-b px-4 py-3 text-sm last:border-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3"><div><Link href={history(remittance.remittanceId)} className="font-medium underline">{remittance.publicReference}</Link><p className="mt-1 text-xs leading-5 text-muted-foreground">Paid {new Date(`${remittance.paidOn}T00:00:00`).toLocaleDateString()}{remittance.externalReference ? ` · ${remittance.externalReference}` : ""}</p></div><span className="flex items-center justify-between gap-3 border-t pt-2 font-mono font-medium sm:block sm:border-0 sm:pt-0"><span className="font-sans text-xs font-medium text-muted-foreground sm:sr-only">Amount</span>{money(remittance.amountMinor, remittance.currencyCode)}</span></div>)}</div> : null}
    </CardContent>
  </Card>;
}
