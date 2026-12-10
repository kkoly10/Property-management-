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

const money = (amountMinor: number, currency: string) => new Intl.NumberFormat(
  "en-US",
  { style: "currency", currency },
).format(amountMinor / 100);

function parseMoneyToMinor(value: string) {
  const normalized = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function OwnerRemittanceForm({
  owner,
  statement,
  disabled,
}: {
  owner: OperatorOwnerStatementContext;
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
  const [success, setSuccess] = useState<{ reference: string; amountMinor: number; receiptId: string | null } | null>(null);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const amountMinor = parseMoneyToMinor(amount);
  const unavailable = disabled || !statement || statement.availableToRemitMinor <= 0 || owner.evidenceDocuments.length === 0;
  const history = (receipt?: string) => ownerRemittanceHistoryPath(owner.ownerEntityId, owner.propertyId, { receipt });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!statement || amountMinor === null) {
      setError("Enter a positive amount with no more than two decimal places.");
      return;
    }
    if (amountMinor > statement.availableToRemitMinor) {
      setError(`The maximum available amount is ${money(statement.availableToRemitMinor, owner.currencyCode)}.`);
      return;
    }
    if (unavailable || busy) return;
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
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch("/api/v1/owner-remittances", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": attempt.current.key,
        },
        body,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(result.error ?? "The remittance could not be recorded.");
      } else {
        setSuccess({ reference: String(result.publicReference), amountMinor: Number(result.amountMinor),
          receiptId: typeof result.remittanceId === "string" ? result.remittanceId : null });
        attempt.current = null;
        setAmount("");
        setExternalReference("");
        router.refresh();
      }
    } catch {
      setError("The remittance response was interrupted. Check the history before trying again.");
    } finally {
      setBusy(false);
    }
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
      {error ? <Alert variant="destructive"><AlertTitle>Remittance not recorded</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {success ? <Alert variant="info"><CheckCircle2 className="h-5 w-5" /><AlertTitle>External remittance recorded</AlertTitle><AlertDescription>
        <p>{money(success.amountMinor, owner.currencyCode)} was reconciled under {success.reference}.</p>
        {success.receiptId ? <Link href={history(success.receiptId)} className="font-medium underline">View recorded remittance</Link> : null}
      </AlertDescription></Alert> : null}
      <form className="grid gap-4 md:grid-cols-2" onSubmit={submit}>
        <div className="space-y-2"><Label htmlFor="remittance-amount">Amount ({owner.currencyCode})</Label><Input id="remittance-amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.target.value)} required disabled={unavailable || busy} /></div>
        <div className="space-y-2"><Label htmlFor="remittance-paid-on">Paid date</Label><Input id="remittance-paid-on" type="date" max={new Date().toISOString().slice(0, 10)} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} required disabled={unavailable || busy} /></div>
        <div className="space-y-2"><Label htmlFor="remittance-reference">External reference</Label><Input id="remittance-reference" value={externalReference} onChange={(event) => setExternalReference(event.target.value)} maxLength={200} placeholder="ACH or check reference" required={owner.settlementOnly} disabled={unavailable || busy} /></div>
        <div className="space-y-2"><Label htmlFor="remittance-evidence">Payment evidence</Label><NativeSelect id="remittance-evidence" value={evidenceDocumentId} onChange={(event) => setEvidenceDocumentId(event.target.value)} required disabled={unavailable || busy}>{owner.evidenceDocuments.map((document) => <option key={document.documentId} value={document.documentId}>{document.title} · {document.originalFilename}</option>)}</NativeSelect></div>
        <Button className="md:col-span-2" type="submit" disabled={unavailable || busy || amountMinor === null || amountMinor > (statement?.availableToRemitMinor ?? 0)}>{busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />}Record funds paid outside Crecy</Button>
      </form>
      {owner.remittances.length ? <div className="overflow-hidden rounded-lg border"><div className="hidden grid-cols-[minmax(0,1fr)_auto] gap-3 border-b bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground sm:grid"><span>Recent remittance</span><span>Amount</span></div>{owner.remittances.map((remittance) => <div key={remittance.remittanceId} className="grid gap-2 border-b px-4 py-3 text-sm last:border-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3"><div><Link href={history(remittance.remittanceId)} className="font-medium underline">{remittance.publicReference}</Link><p className="mt-1 text-xs leading-5 text-muted-foreground">Paid {new Date(`${remittance.paidOn}T00:00:00`).toLocaleDateString()}{remittance.externalReference ? ` · ${remittance.externalReference}` : ""}</p></div><span className="flex items-center justify-between gap-3 border-t pt-2 font-mono font-medium sm:block sm:border-0 sm:pt-0"><span className="font-sans text-xs font-medium text-muted-foreground sm:sr-only">Amount</span>{money(remittance.amountMinor, remittance.currencyCode)}</span></div>)}</div> : null}
    </CardContent>
  </Card>;
}
