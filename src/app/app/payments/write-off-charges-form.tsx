"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, LoaderCircle, Ban } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CurrencyCode, WriteOffCharge } from "@/lib/data/finance";
import { matchingWriteOffReceipt, paymentReviewActorHeader } from "@/lib/validation/finance";
import { readWriteOffChargePage } from "./write-off-actions";

type ChargePage = { charges: WriteOffCharge[]; nextId: string | null; total: number };
const maximumCharges = 100;
const errorSchema = z.object({ error: z.string().min(1) });
const rejectionStatuses = new Set([400, 401, 403, 404, 409, 422]);
type SubmissionError = { kind: "rejected"; message: string } | { kind: "unconfirmed"; message?: string };
type WriteOffOperation = { key: string; body: string; unconfirmed: boolean; actorId: string; organizationId: string;
  tenancyId: string; currencyCode: CurrencyCode; chargeIds: string[] };

export function WriteOffChargesForm({ organizationId, actorId, tenancyId, currencyCode, initialPage, returnHref, disabled }: {
  organizationId: string; actorId: string | null; tenancyId: string; currencyCode: CurrencyCode;
  initialPage: ChargePage; returnHref: string; disabled: boolean;
}) {
  const money = useMemo(() => (amount: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: currencyCode }).format(amount / 100), [currencyCode]);
  const [chargePage, setChargePage] = useState(initialPage);
  const [afterId, setAfterId] = useState<string | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [pageError, setPageError] = useState(false);
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<SubmissionError | null>(null);
  const [result, setResult] = useState<ReturnType<typeof matchingWriteOffReceipt>>(null);
  const operation = useRef<WriteOffOperation | null>(null);

  const chargeIds = Object.keys(selected).sort();
  const selectedTotal = Object.values(selected).reduce((total, remainingMinor) => total + remainingMinor, 0);

  function changed() { operation.current = null; setError(null); }

  function toggle({ chargeId, remainingMinor }: WriteOffCharge) {
    setSelected((current) => {
      const next = { ...current };
      if (Object.hasOwn(next, chargeId)) delete next[chargeId];
      else if (Object.keys(next).length < maximumCharges) next[chargeId] = remainingMinor;
      return next;
    });
    changed();
  }

  async function load(after: string | null) {
    setLoadingPage(true);
    setPageError(false);
    try {
      const next = await readWriteOffChargePage(tenancyId, after);
      if (!next) { setPageError(true); return; }
      setChargePage(next);
      setAfterId(after);
    } catch { setPageError(true); }
    finally { setLoadingPage(false); }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !actorId || pending || loadingPage || !chargeIds.length || reason.trim().length < 3) return;
    const submitted = operation.current ??= { key: crypto.randomUUID(), unconfirmed: false, actorId, organizationId, tenancyId, currencyCode, chargeIds,
      body: JSON.stringify({ organizationId, tenancyId, chargeIds, reason: reason.trim() }) };
    if (submitted.actorId !== actorId || submitted.organizationId !== organizationId || submitted.tenancyId !== tenancyId) {
      setError({ kind: submitted.unconfirmed ? "unconfirmed" : "rejected", message: "Return to the original account and workspace to continue." });
      return;
    }
    setPending(true); setError(null);
    function markUnconfirmed(message?: string) {
      submitted.unconfirmed = true;
      setError({ kind: "unconfirmed", message });
    }
    try {
      const response = await fetch("/api/v1/receivable-write-offs", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": submitted.key,
          [paymentReviewActorHeader]: submitted.actorId },
        body: submitted.body,
      });
      if (!response.ok && !rejectionStatuses.has(response.status)) { markUnconfirmed(); return; }
      const body: unknown = await response.json();
      if (!response.ok) {
        const rejection = errorSchema.safeParse(body);
        if (rejection.success && !submitted.unconfirmed) setError({ kind: "rejected", message: rejection.data.error });
        else markUnconfirmed(rejection.success ? rejection.data.error : undefined);
        return;
      }
      const receipt = matchingWriteOffReceipt(body, submitted.tenancyId, submitted.chargeIds);
      if (response.status !== 201 || !receipt || receipt.currencyCode !== submitted.currencyCode) { markUnconfirmed(); return; }
      setResult(receipt);
    } catch {
      markUnconfirmed();
    } finally {
      setPending(false);
    }
  }

  if (result) return <div className="space-y-3">
    <Alert className="border-[#abefc6] bg-[#ecfdf3] text-success"><CheckCircle2 className="h-5 w-5" /><AlertTitle>Wrote off {money(result.writtenOffMinor)}</AlertTitle><AlertDescription>{result.chargeCount} charge{result.chargeCount === 1 ? "" : "s"} recognized as uncollectible.</AlertDescription></Alert>
    <Button asChild variant="outline"><Link href={returnHref}>Back to write-offs</Link></Button>
  </div>;

  return <form onSubmit={submit} className="space-y-3 rounded-lg border border-destructive/40 p-4">
    <p className="text-sm font-semibold">Write off uncollectible charges</p>
    <div className="space-y-2">{chargePage.charges.map((charge) => <label key={charge.chargeId} className="flex items-center justify-between gap-3 text-sm">
      <span className="flex items-center gap-2"><input type="checkbox" value={charge.chargeId} checked={Object.hasOwn(selected, charge.chargeId)}
        disabled={disabled || pending || loadingPage || (chargeIds.length === maximumCharges && !Object.hasOwn(selected, charge.chargeId))}
        onChange={() => toggle(charge)} />{charge.description} <span className="text-xs text-muted-foreground">due {charge.dueDate}</span></span>
      <span className="font-mono">{money(charge.remainingMinor)}</span>
    </label>)}</div>
    {afterId || chargePage.nextId || pageError ? <nav aria-label="Write-off charge pages" className="flex flex-wrap items-center gap-2">
      <p className="text-xs text-muted-foreground">Showing {chargePage.charges.length} of {chargePage.total} charges</p>
      {afterId || pageError ? <Button type="button" variant="outline" size="sm" disabled={disabled || pending || loadingPage} onClick={() => void load(null)}>First charge page</Button> : null}
      {chargePage.nextId ? <Button type="button" variant="outline" size="sm" disabled={disabled || pending || loadingPage} onClick={() => void load(chargePage.nextId)}>Next charge page</Button> : null}
    </nav> : null}
    {pageError ? <p role="alert" className="text-sm text-muted-foreground">This charge page is unavailable. Start from the first charge page.</p> : null}
    <div className="space-y-2"><Label htmlFor={`writeoff-reason-${tenancyId}`}>Reason</Label><Textarea id={`writeoff-reason-${tenancyId}`} rows={2} required minLength={3} maxLength={1000} placeholder="Tenant moved out; the remaining balance is uncollectible." value={reason} disabled={disabled || pending} onChange={(event) => { setReason(event.target.value); changed(); }} /></div>
    {error?.kind === "rejected" ? <Alert variant="destructive"><AlertTitle>Not written off</AlertTitle><AlertDescription>{error.message}</AlertDescription></Alert> : null}
    {error?.kind === "unconfirmed" ? <Alert variant="warning">
      <AlertTitle>Write-off outcome unconfirmed</AlertTitle>
      <AlertDescription>
        <p>The write-off may have been recorded. Retry the original submission without changing the charges or reason.</p>
        {error.message ? <p>{error.message}</p> : null}
      </AlertDescription>
    </Alert> : null}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{chargeIds.length ? `${chargeIds.length} selected · ${money(selectedTotal)}` : "Select at least one charge"}</span>
        {chargeIds.length ? <Button type="button" variant="ghost" size="sm" disabled={pending || loadingPage} onClick={() => { setSelected({}); changed(); }}>Clear selection</Button> : null}
      </div>
      <div className="flex gap-2">
        {pending ? null : <Button asChild variant="ghost" size="sm"><Link href={returnHref}>Cancel</Link></Button>}
        <Button type="submit" variant="destructive" size="sm" disabled={disabled || !actorId || pending || loadingPage || !chargeIds.length || reason.trim().length < 3}>
          {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}{error?.kind === "unconfirmed" ? "Retry write-off" : "Write off"}
        </Button>
      </div>
    </div>
  </form>;
}
