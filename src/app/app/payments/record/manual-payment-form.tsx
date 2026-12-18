"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { CheckCircle2, LoaderCircle, ReceiptText, ShieldCheck, Upload } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { ManualPaymentOption } from "@/lib/data/finance";
import { uploadPrivateDocument, waitForScan } from "@/lib/documents/upload-client";
import { homeLabel } from "@/lib/format/home-label";
import { paymentReviewActorHeader } from "@/lib/validation/finance";

const receiptSchema = z.object({ paymentId: z.uuid(), publicReference: z.string().min(1), receiptDocumentId: z.uuid(), reconciliationStatus: z.string().min(1),
  unappliedMinor: z.number().int().nonnegative().optional() });
const evidenceMimeTypes = "application/pdf,image/jpeg,image/png";
type EvidenceUpload = { state: "idle" } | { state: "working"; message: string } | { state: "failed"; message: string };
const rejectionSchema = z.object({ error: z.string().min(1) });
const rejectionStatuses = new Set([400, 401, 403, 409, 422]);
type SubmissionError = { kind: "rejected"; message: string } | { kind: "unconfirmed"; message?: string };
type PaymentOperation = { key: string; body: string; actorId: string; organizationId: string; unconfirmed: boolean };
const money = (amount: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount / 100);
const toMinor = (value: string) => { const number = Number(value); return Number.isFinite(number) && Number.isSafeInteger(Math.round(number * 100)) ? Math.round(number * 100) : null; };
const localNow = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

export function ManualPaymentForm({ options, organizationId, actorId, disabled }: {
  options: ManualPaymentOption[]; organizationId: string | null; actorId: string | null; disabled: boolean;
}) {
  const [tenancyId, setTenancyId] = useState(options[0]?.tenancyId ?? "");
  const [source, setSource] = useState("check");
  const [amount, setAmount] = useState("");
  const [receivedAt, setReceivedAt] = useState(localNow);
  const [reason, setReason] = useState("");
  const [evidenceDocumentId, setEvidenceDocumentId] = useState("");
  const [externalReference, setExternalReference] = useState("");
  // Receipts uploaded here, per tenancy, until the page reloads and lists them from the server.
  const [uploadedEvidence, setUploadedEvidence] = useState<Record<string, { documentId: string; title: string }[]>>({});
  const [evidenceUpload, setEvidenceUpload] = useState<EvidenceUpload>({ state: "idle" });
  const evidenceFile = useRef<HTMLInputElement>(null);
  const [allocations, setAllocations] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<SubmissionError | null>(null);
  const [result, setResult] = useState<z.infer<typeof receiptSchema> | null>(null);
  const operation = useRef<PaymentOperation | null>(null);
  const selected = options.find((option) => option.tenancyId === tenancyId);
  const amountMinor = toMinor(amount);
  const parsedAllocations = Object.entries(allocations).flatMap(([chargeId, value]) => { const amountMinor = toMinor(value); return amountMinor && amountMinor > 0 ? [{ chargeId, amountMinor }] : []; });
  const allocatedMinor = parsedAllocations.reduce((total, allocation) => total + allocation.amountMinor, 0);
  const creditMinor = amountMinor && amountMinor > allocatedMinor ? amountMinor - allocatedMinor : 0;
  const evidenceChoices = [...(uploadedEvidence[tenancyId] ?? []),
    ...(selected?.evidenceDocuments ?? []).filter((document) => !(uploadedEvidence[tenancyId] ?? []).some((item) => item.documentId === document.documentId))];
  const currency = selected?.currencyCode ?? "USD";

  async function uploadEvidence() {
    const file = evidenceFile.current?.files?.[0];
    if (!file || !selected?.propertyId || !organizationId || evidenceUpload.state === "working") return;
    const forTenancy = tenancyId;
    const title = `Payment evidence · ${externalReference.trim() || file.name}`.slice(0, 200);
    setEvidenceUpload({ state: "working", message: "Uploading the receipt…" });
    try {
      const { documentId } = await uploadPrivateDocument({ organizationId, parent: { type: "property", id: selected.propertyId },
        documentType: "payment_evidence", title, file });
      setEvidenceUpload({ state: "working", message: "Checking the file for malware. This usually takes under a minute…" });
      const scan = await waitForScan(documentId);
      if (scan === "rejected") { setEvidenceUpload({ state: "failed", message: "The file did not pass the malware scan. Upload a different copy." }); return; }
      if (scan !== "clean") { setEvidenceUpload({ state: "failed", message: "The scan is taking longer than usual. Reload this page in a minute; the receipt will be listed once it passes." }); return; }
      setUploadedEvidence((current) => ({ ...current, [forTenancy]: [{ documentId, title }, ...(current[forTenancy] ?? [])] }));
      if (forTenancy === tenancyId) { setEvidenceDocumentId(documentId); changed(); }
      if (evidenceFile.current) evidenceFile.current.value = "";
      setEvidenceUpload({ state: "idle" });
    } catch (caught) {
      setEvidenceUpload({ state: "failed", message: caught instanceof Error && caught.message ? caught.message : "The receipt could not be uploaded. Try again." });
    }
  }

  function changed() { operation.current = null; setReviewing(false); setResult(null); setError(null); }

  async function confirm(submitted: PaymentOperation) {
    if (submitted.actorId !== actorId || submitted.organizationId !== organizationId) {
      setError({ kind: submitted.unconfirmed ? "unconfirmed" : "rejected", message: "Return to the original account and workspace to continue." });
      return;
    }
    setPending(true);
    setError(null);
    function markUnconfirmed(message?: string) {
      submitted.unconfirmed = true;
      setError({ kind: "unconfirmed", message });
    }
    try {
      const response = await fetch("/api/v1/manual-payments", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": submitted.key,
          [paymentReviewActorHeader]: submitted.actorId }, body: submitted.body,
      });
      if (!response.ok && !rejectionStatuses.has(response.status)) { markUnconfirmed(); return; }
      const body: unknown = await response.json();
      if (!response.ok) {
        const rejection = rejectionSchema.safeParse(body);
        if (rejection.success && !submitted.unconfirmed) setError({ kind: "rejected", message: rejection.data.error });
        else markUnconfirmed(rejection.success ? rejection.data.error : undefined);
        return;
      }
      const receipt = receiptSchema.safeParse(body);
      if (!receipt.success) { markUnconfirmed(); return; }
      setResult(receipt.data);
    } catch { markUnconfirmed(); }
    finally { setPending(false); }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || pending || !actorId || !organizationId) return;
    if (operation.current) {
      if (reviewing) await confirm(operation.current);
      return;
    }
    if (!selected || selected.organizationId !== organizationId) return;
    if (!amountMinor || amountMinor <= 0) { setError({ kind: "rejected", message: "Enter the amount received." }); return; }
    if (allocatedMinor > amountMinor) { setError({ kind: "rejected", message: "The amounts applied to charges add up to more than the payment." }); return; }
    if (amountMinor > selected.evidenceThresholdMinor && !evidenceDocumentId) { setError({ kind: "rejected", message: "Select scanned-clean payment evidence before continuing." }); return; }
    const receivedTime = new Date(receivedAt);
    if (!Number.isFinite(receivedTime.getTime())) { setError({ kind: "rejected", message: "Enter a valid received date and time." }); return; }
    operation.current = { key: crypto.randomUUID(), actorId, organizationId, unconfirmed: false, body: JSON.stringify({
      organizationId: selected.organizationId, tenancyId, source, amountMinor, currencyCode: selected.currencyCode,
      receivedAt: receivedTime.toISOString(), reason, evidenceDocumentId: evidenceDocumentId || undefined,
      externalReference: externalReference || undefined, allocations: parsedAllocations,
    }) };
    setReviewing(true);
    setError(null);
  }

  if (result) return <Card className="border-[#abefc6] bg-[#f6fef9]"><CardHeader><CheckCircle2 className="mb-2 h-10 w-10 text-success" /><CardTitle>Payment recorded</CardTitle><CardDescription>{result.publicReference} posted{result.unappliedMinor ? <> · {money(result.unappliedMinor, currency)} is held as the renter&apos;s credit. Apply it to a charge from the payment page once one is due.</> : " and applied to the charges you chose."} Its reconciliation status is {result.reconciliationStatus}.</CardDescription></CardHeader><CardContent className="flex flex-wrap gap-3"><Button asChild><Link href={`/receipts/${result.receiptDocumentId}?from=operator`}><ReceiptText className="h-4 w-4" />Open receipt</Link></Button>{result.unappliedMinor ? <Button asChild variant="outline"><Link href={`/app/payments/${result.paymentId}`}>Open payment</Link></Button> : null}<Button asChild variant="outline"><Link href="/app/payments">Return to payments</Link></Button></CardContent></Card>;

  const unconfirmed = error?.kind === "unconfirmed";
  return <form onSubmit={submit} className="space-y-6">
    <fieldset disabled={pending || unconfirmed} className="grid gap-6">
    <Card><CardHeader><CardTitle>Payment details</CardTitle><CardDescription>Use the received date and source shown on the external evidence.</CardDescription></CardHeader><CardContent className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2 sm:col-span-2"><Label htmlFor="payment-tenancy">Resident and home</Label><NativeSelect id="payment-tenancy" required value={tenancyId} disabled={disabled || pending} onChange={(event) => { setTenancyId(event.target.value); setAllocations({}); setEvidenceDocumentId(""); changed(); }}><option value="" disabled>Select tenancy</option>{options.map((option) => <option key={option.tenancyId} value={option.tenancyId}>{option.householdName} · {homeLabel(option.propertyName, option.unitCode, "en-US", ", ")}{option.tenancyStatus === "closed" ? " · Former tenancy" : option.tenancyStatus === "scheduled" ? " · Lease starts later" : ""}</option>)}</NativeSelect></div>
      <div className="space-y-2"><Label htmlFor="payment-source">Method</Label><NativeSelect id="payment-source" value={source} onChange={(event) => { setSource(event.target.value); changed(); }}><option value="cash">Cash</option><option value="check">Check</option><option value="external_bank_transfer">External bank transfer</option><option value="other_manual">Other manual</option></NativeSelect></div>
      <div className="space-y-2"><Label htmlFor="payment-amount">Amount ({selected?.currencyCode ?? "currency"})</Label><Input id="payment-amount" required inputMode="decimal" placeholder="850.00" value={amount} onChange={(event) => { setAmount(event.target.value); changed(); }} /></div>
      <div className="space-y-2"><Label htmlFor="received-at">Received at</Label><Input id="received-at" type="datetime-local" required value={receivedAt} onChange={(event) => { setReceivedAt(event.target.value); changed(); }} /></div>
      <div className="space-y-2"><Label htmlFor="external-reference">External reference</Label><Input id="external-reference" maxLength={160} placeholder="Check or transfer reference" value={externalReference} onChange={(event) => { setExternalReference(event.target.value); changed(); }} /></div>
      <div className="space-y-2 sm:col-span-2"><Label htmlFor="payment-reason">Reason</Label><Input id="payment-reason" required minLength={3} maxLength={1000} placeholder="Where and how the payment was received" value={reason} onChange={(event) => { setReason(event.target.value); changed(); }} /></div>
      <div className="space-y-2 sm:col-span-2"><Label htmlFor="payment-evidence">Scanned-clean evidence</Label><NativeSelect id="payment-evidence" required={Boolean(amountMinor && selected && amountMinor > selected.evidenceThresholdMinor)} value={evidenceDocumentId} onChange={(event) => { setEvidenceDocumentId(event.target.value); changed(); }}><option value="">Select evidence</option>{evidenceChoices.map((document) => <option key={document.documentId} value={document.documentId}>{document.title}</option>)}</NativeSelect><p className="text-xs text-muted-foreground">Evidence is required above {money(selected?.evidenceThresholdMinor ?? 0, currency)}.</p>
        {selected?.propertyId ? <div className="space-y-2 rounded-lg border border-dashed p-3">
          <Label htmlFor="payment-evidence-file">Or upload the check, receipt or bank record</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input id="payment-evidence-file" ref={evidenceFile} type="file" accept={evidenceMimeTypes} className="max-w-xs" disabled={disabled || evidenceUpload.state === "working"} />
            <Button type="button" variant="outline" size="sm" disabled={disabled || !organizationId || evidenceUpload.state === "working"} onClick={() => void uploadEvidence()}>
              {evidenceUpload.state === "working" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}Upload
            </Button>
          </div>
          <p role="status" className="text-xs text-muted-foreground">{evidenceUpload.state === "idle" ? "PDF, JPG or PNG. It is scanned before it can be used, then selected here." : evidenceUpload.message}</p>
        </div> : null}</div>
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Allocate to charges</CardTitle><CardDescription>Apply the payment to open charges. Anything you don&apos;t apply is held as the renter&apos;s credit, ready to apply when the next charge is due.</CardDescription></CardHeader><CardContent className="space-y-4">{selected?.charges.length ? selected.charges.map((charge) => <div key={charge.chargeId} className="grid gap-3 rounded-lg border p-4 sm:grid-cols-[1fr_180px] sm:items-end"><div><p className="font-semibold">{charge.description}</p><p className="mt-1 text-sm text-muted-foreground">Due {charge.dueDate} · {money(charge.remainingMinor, selected.currencyCode)} remaining</p></div><div className="space-y-2"><Label htmlFor={`allocation-${charge.chargeId}`}>Apply</Label><Input id={`allocation-${charge.chargeId}`} inputMode="decimal" placeholder="0.00" value={allocations[charge.chargeId] ?? ""} onChange={(event) => { setAllocations((current) => ({ ...current, [charge.chargeId]: event.target.value })); changed(); }} /></div></div>) : <p className="text-sm text-muted-foreground">No charges are open yet. The whole payment will be held as the renter&apos;s credit.</p>}<div className="space-y-1 border-t pt-4 text-sm"><div className="flex justify-between"><span className="text-muted-foreground">Applied to charges</span><span className={`font-mono font-semibold ${amountMinor && allocatedMinor > amountMinor ? "text-destructive" : "text-foreground"}`}>{money(allocatedMinor, currency)} / {money(amountMinor ?? 0, currency)}</span></div>{creditMinor ? <div className="flex justify-between"><span className="text-muted-foreground">Held as credit</span><span className="font-mono font-semibold">{money(creditMinor, currency)}</span></div> : null}</div></CardContent></Card>
    </fieldset>
    {reviewing && !unconfirmed ? <Alert variant="warning"><ShieldCheck className="h-5 w-5" /><AlertTitle>Final review</AlertTitle><AlertDescription>This action creates an immutable receipt and balanced journal. It cannot be edited after posting; corrections require a reversal.</AlertDescription></Alert> : null}
    {error?.kind === "rejected" ? <Alert variant="destructive"><AlertTitle>Payment stopped</AlertTitle><AlertDescription>{error.message}</AlertDescription></Alert> : null}
    {unconfirmed ? <Alert variant="warning">
      <AlertTitle>Payment outcome unconfirmed</AlertTitle>
      <AlertDescription>
        <p>The payment may have been recorded. Retry confirmation to recover the original receipt.</p>
        {error.message ? <p>{error.message}</p> : null}
      </AlertDescription>
    </Alert> : null}
    <Button className="w-full" size="lg" disabled={disabled || !actorId || !organizationId || pending || (!reviewing && !selected)}>
      {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
      {pending ? "Recording…" : unconfirmed ? "Retry payment confirmation" : reviewing ? "Confirm and record payment" : "Review payment"}
    </Button>
  </form>;
}
