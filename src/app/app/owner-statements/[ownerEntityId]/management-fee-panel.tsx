"use client";

import { useRef, useState } from "react";
import { CheckCircle2, LoaderCircle, Percent } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { PropertyManagementFee } from "@/lib/data/management-fees";

const money = (amountMinor: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);
const day = (date: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

type FeeKind = "none" | "percent_of_income" | "flat_per_period";

/** "8" or "8.25" percent as basis points; null when it is not a usable rate (0 < rate <= 50). */
export function percentToBps(value: string) {
  const cleaned = value.replace(/[%\s]/g, "");
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(cleaned)) return null;
  const bps = Math.round(Number(cleaned) * 100);
  return bps >= 1 && bps <= 5000 ? bps : null;
}

/** "250" or "1,250.50" as minor units; null when it is not a positive amount. */
export function amountToMinor(value: string) {
  const cleaned = value.replace(/[,\s$]/g, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return null;
  const minor = Math.round(Number(cleaned) * 100);
  return minor > 0 ? minor : null;
}

export function describePolicy(fee: PropertyManagementFee) {
  const policy = fee.policy;
  if (!policy || policy.feeKind === "none") return "No management fee is set for this property.";
  if (policy.feeKind === "percent_of_income") return `${(policy.rateBps ?? 0) / 100}% of the property's income for each statement period.`;
  return `${money(policy.flatMinor ?? 0, fee.currencyCode)} for each statement period.`;
}

const BLOCKED: Record<string, string> = {
  invalid_period: "Choose a period of up to one year, with the end on or after the start.",
  period_not_over: "This period has not ended yet.",
  no_policy: "Set the fee for this property first.",
  already_posted: "A fee is already posted for part of this period.",
  nothing_due: "There is no income in this period, so there is no fee to charge.",
};

async function send(propertyId: string, key: string, body: object) {
  const response = await fetch(`/api/v1/properties/${propertyId}/management-fee`, {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(payload.error ?? "The fee could not be saved. Try again.");
}

export function ManagementFeePanel({ initial, organizationId, disabled }: {
  initial: PropertyManagementFee; organizationId: string; disabled: boolean;
}) {
  const [fee, setFee] = useState(initial);
  const [kind, setKind] = useState<FeeKind>(initial.policy?.feeKind ?? "none");
  const [rate, setRate] = useState(initial.policy?.rateBps ? String(initial.policy.rateBps / 100) : "");
  const [flat, setFlat] = useState(initial.policy?.flatMinor ? (initial.policy.flatMinor / 100).toFixed(2) : "");
  const [periodStart, setPeriodStart] = useState(initial.quote.periodStart ?? "");
  const [periodEnd, setPeriodEnd] = useState(initial.quote.periodEnd ?? "");
  const [reversing, setReversing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<null | "policy" | "check" | "post" | "reverse">(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const keys = useRef<Record<string, string | null>>({});
  const keyFor = (action: string) => (keys.current[action] ??= crypto.randomUUID());
  const forget = (action: string) => { keys.current[action] = null; };
  const quoteMatchesDates = fee.quote.periodStart === periodStart && fee.quote.periodEnd === periodEnd;

  async function refresh(start = periodStart, end = periodEnd) {
    const search = new URLSearchParams({ organizationId, periodStart: start, periodEnd: end });
    const response = await fetch(`/api/v1/properties/${fee.propertyId}/management-fee?${search}`, { cache: "no-store" });
    const payload = await response.json().catch(() => ({})) as PropertyManagementFee & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? "The management fee could not be loaded.");
    setFee(payload);
  }

  async function run(action: "policy" | "check" | "post" | "reverse", work: () => Promise<string | null>) {
    setBusy(action); setError(null); setNotice(null);
    try {
      const message = await work();
      setNotice(message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  }

  const savePolicy = () => run("policy", async () => {
    const rateBps = kind === "percent_of_income" ? percentToBps(rate) : null;
    const flatMinor = kind === "flat_per_period" ? amountToMinor(flat) : null;
    if (kind === "percent_of_income" && rateBps === null) throw new Error("Enter a rate between 0.01% and 50%, such as 8.");
    if (kind === "flat_per_period" && flatMinor === null) throw new Error("Enter an amount such as 150 or 1,250.50.");
    try {
      await send(fee.propertyId, keyFor("policy"), { action: "policy", organizationId, feeKind: kind, rateBps, flatMinor, expectedVersion: fee.policy?.version ?? 0 });
    } catch (caught) { forget("policy"); throw caught; }
    forget("policy");
    await refresh();
    return "Fee saved.";
  });

  const check = () => run("check", async () => { await refresh(); return null; });

  const post = () => run("post", async () => {
    try {
      await send(fee.propertyId, keyFor("post"), { action: "post", organizationId, periodStart, periodEnd, expectedAmountMinor: fee.quote.amountMinor });
    } catch (caught) { forget("post"); throw caught; }
    forget("post");
    await refresh();
    return "Fee posted. Calculate the statement again to include it; if that period is already finalized, finalize a corrected version.";
  });

  const reverse = (postingId: string) => run("reverse", async () => {
    if (!reason.trim()) throw new Error("Say why the fee is being reversed.");
    try {
      await send(fee.propertyId, keyFor(`reverse:${postingId}`), { action: "reverse", organizationId, postingId, reason });
    } catch (caught) { forget(`reverse:${postingId}`); throw caught; }
    forget(`reverse:${postingId}`);
    setReversing(null); setReason("");
    await refresh();
    return "Fee reversed. Calculate the statement again; if that period is already finalized, finalize a corrected version.";
  });

  const locked = disabled || busy !== null;
  return <Card>
    <CardHeader className="flex-row items-start gap-4 border-b">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground"><Percent aria-hidden="true" className="h-5 w-5" /></span>
      <div><CardTitle>Management fee</CardTitle>
        <CardDescription>Posted to the ledger as management fee income for {fee.propertyName}. Statements show it as the management fee and lower what the owners are owed by the same amount, split by ownership.</CardDescription></div>
    </CardHeader>
    <CardContent className="space-y-6 pt-6">
      {error ? <Alert variant="destructive"><AlertTitle>Not saved</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {notice ? <p role="status" className="flex items-center gap-1.5 text-sm text-success"><CheckCircle2 className="h-4 w-4" />{notice}</p> : null}

      <section aria-labelledby="fee-policy-heading" className="space-y-3">
        <h3 id="fee-policy-heading" className="text-sm font-semibold">Fee for this property</h3>
        <p className="text-sm text-muted-foreground">{describePolicy(fee)}</p>
        {fee.canManage ? <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,10rem)_auto] sm:items-end">
          <div className="space-y-1.5"><Label htmlFor="fee-kind">Fee type</Label>
            <NativeSelect id="fee-kind" value={kind} disabled={locked} onChange={(event) => { setKind(event.target.value as FeeKind); forget("policy"); }}>
              <option value="none">No fee</option><option value="percent_of_income">Percent of income</option><option value="flat_per_period">Flat amount per period</option>
            </NativeSelect></div>
          {kind === "percent_of_income" ? <div className="space-y-1.5"><Label htmlFor="fee-rate">Rate (%)</Label>
            <Input id="fee-rate" inputMode="decimal" placeholder="8" value={rate} disabled={locked} onChange={(event) => { setRate(event.target.value); forget("policy"); }} /></div> : null}
          {kind === "flat_per_period" ? <div className="space-y-1.5"><Label htmlFor="fee-flat">Amount ({fee.currencyCode})</Label>
            <Input id="fee-flat" inputMode="decimal" placeholder="150.00" value={flat} disabled={locked} onChange={(event) => { setFlat(event.target.value); forget("policy"); }} /></div> : null}
          <Button type="button" variant="outline" disabled={locked} onClick={savePolicy}>{busy === "policy" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}Save fee</Button>
        </div> : <p className="text-sm text-muted-foreground">Only people who manage both owners and finances for this property can change or post its fee.</p>}
      </section>

      <section aria-labelledby="fee-period-heading" className="space-y-3 border-t pt-5">
        <h3 id="fee-period-heading" className="text-sm font-semibold">Charge the fee for a period</h3>
        <div className="grid gap-3 sm:grid-cols-[repeat(2,minmax(0,11rem))_auto] sm:items-end">
          <div className="space-y-1.5"><Label htmlFor="fee-start">From</Label><Input id="fee-start" type="date" value={periodStart} disabled={locked} onChange={(event) => setPeriodStart(event.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="fee-end">To</Label><Input id="fee-end" type="date" value={periodEnd} disabled={locked} onChange={(event) => setPeriodEnd(event.target.value)} /></div>
          <Button type="button" variant="outline" disabled={locked || !periodStart || !periodEnd} onClick={check}>{busy === "check" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}Check fee</Button>
        </div>
        {quoteMatchesDates ? <div className="rounded-lg border bg-muted/30 p-4 text-sm">
          {fee.quote.postable ? <>
            <p>{fee.quote.basisMinor !== null && fee.policy?.rateBps
              ? <>{fee.policy.rateBps / 100}% of {money(fee.quote.basisMinor, fee.currencyCode)} income = </> : <>Flat fee: </>}
              <span className="font-mono font-semibold">{money(fee.quote.amountMinor, fee.currencyCode)}</span></p>
            {fee.canManage ? <Button type="button" className="mt-3" disabled={locked} onClick={post}>
              {busy === "post" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}Post {money(fee.quote.amountMinor, fee.currencyCode)} fee
            </Button> : null}
          </> : <p className="text-muted-foreground">{BLOCKED[fee.quote.blockedReason ?? ""] ?? "No fee can be posted for this period."}</p>}
        </div> : <p className="text-sm text-muted-foreground">Check the fee for these dates before posting it.</p>}
      </section>

      {fee.postings.length ? <section aria-labelledby="fee-history-heading" className="space-y-2 border-t pt-5">
        <h3 id="fee-history-heading" className="text-sm font-semibold">Posted fees</h3>
        <ul className="divide-y rounded-lg border">{fee.postings.map((posting) => <li key={posting.postingId} className="space-y-2 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{day(posting.periodStart)} – {day(posting.periodEnd)}</span>
            <span className="flex items-center gap-2"><span className="font-mono">{money(posting.amountMinor, posting.currencyCode)}</span>
              {posting.reversedAt ? <Badge variant="neutral">Reversed</Badge> : fee.canManage && reversing !== posting.postingId
                ? <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => { setReversing(posting.postingId); setReason(""); }}>Reverse</Button> : null}</span>
          </div>
          {posting.reversedAt && posting.reversalReason ? <p className="text-xs text-muted-foreground">Reversed: {posting.reversalReason}</p> : null}
          {reversing === posting.postingId ? <div className="flex flex-col gap-2 sm:flex-row">
            <Input aria-label="Why is this fee being reversed?" placeholder="Why is this fee being reversed?" maxLength={500} value={reason} disabled={locked} onChange={(event) => setReason(event.target.value)} />
            <Button type="button" size="sm" variant="destructive" disabled={locked} onClick={() => reverse(posting.postingId)}>Reverse fee</Button>
            <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => setReversing(null)}>Cancel</Button>
          </div> : null}
        </li>)}</ul>
      </section> : null}
    </CardContent>
  </Card>;
}
