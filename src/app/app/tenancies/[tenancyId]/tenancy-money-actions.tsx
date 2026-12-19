"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  endedRecurringChargeSchema, lateFeeRuleReceiptSchema, paymentRulesReceiptSchema, postedChargeSchema, recurringChargeReceiptSchema,
  recurringChargeTypes, rentChangeReceiptSchema, tenancyChargeTypeLabels, tenancyChargeTypes, voidedChargeSchema,
  type RecurringChargeType, type TenancyChargeType,
} from "@/lib/validation/tenancy-charges";
import { formatDay, formatMinor, proratedMinor, toMinor } from "@/lib/tenancies/charge-money";

const rejection = z.object({ error: z.string().min(1) });
type Outcome = { kind: "error" | "done"; text: string } | null;

/** One POST with a stable idempotency key per attempt, the router refreshed on success. */
export function useCommand<T>(receipt: z.ZodType<T>) {
  const router = useRouter();
  const key = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  async function run(url: string, body: unknown, done: (result: T) => string) {
    if (pending) return false;
    setPending(true);
    setOutcome(null);
    key.current ??= crypto.randomUUID();
    try {
      const response = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": key.current }, body: JSON.stringify(body),
      });
      const json: unknown = await response.json().catch(() => null);
      const parsed = receipt.safeParse(json);
      if (response.ok && parsed.success) {
        key.current = null;
        setOutcome({ kind: "done", text: done(parsed.data) });
        router.refresh();
        return true;
      }
      key.current = null;
      const reason = rejection.safeParse(json);
      setOutcome({ kind: "error", text: reason.success ? reason.data.error : "That did not save. Try again." });
    } catch {
      setOutcome({ kind: "error", text: "The connection dropped. Refresh to see whether it was saved before trying again." });
    } finally {
      setPending(false);
    }
    return false;
  }
  return { run, pending, outcome, reset: () => { key.current = null; setOutcome(null); } };
}

export function OutcomeAlert({ outcome }: { outcome: Outcome }) {
  if (!outcome) return null;
  return <Alert variant={outcome.kind === "error" ? "destructive" : "default"} role="status">
    {outcome.kind === "done" ? <CheckCircle2 aria-hidden="true" className="h-4 w-4" /> : null}
    <AlertDescription>{outcome.text}</AlertDescription>
  </Alert>;
}

export function AddChargeForm({ organizationId, tenancyId, currencyCode, today, monthlyRentMinor, disabled }: {
  organizationId: string; tenancyId: string; currencyCode: string; today: string; monthlyRentMinor: number | null; disabled: boolean;
}) {
  const [chargeType, setChargeType] = useState<TenancyChargeType>("late_fee");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState(today);
  const [prorate, setProrate] = useState(false);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const command = useCommand(postedChargeSchema);
  const proration = prorate && monthlyRentMinor ? proratedMinor(monthlyRentMinor, from, to) : null;
  const amountMinor = proration ? proration.amountMinor : toMinor(amount);
  const finalDescription = proration && !description.trim()
    ? `Prorated rent, ${formatDay(from)} to ${formatDay(to)} (${proration.days} of ${proration.daysInMonth} days)` : description.trim();
  const changed = () => command.reset();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!amountMinor) return;
    const saved = await command.run(`/api/v1/tenancies/${tenancyId}/charges`,
      { organizationId, chargeType, description: finalDescription, amountMinor, dueDate },
      (result) => `Added ${formatMinor(result.amountMinor, currencyCode)}. Residents with portal access are emailed.`);
    if (saved) { setDescription(""); setAmount(""); setProrate(false); }
  }

  return <form className="space-y-3" onSubmit={submit} aria-label="Add a charge">
    <div className="space-y-1.5">
      <Label htmlFor="charge-type">Charge for</Label>
      <NativeSelect id="charge-type" value={chargeType} disabled={disabled || command.pending}
        onChange={(event) => { setChargeType(event.target.value as TenancyChargeType); if (event.target.value !== "rent") setProrate(false); changed(); }}>
        {tenancyChargeTypes.map((type) => <option key={type} value={type}>{tenancyChargeTypeLabels[type]}</option>)}
      </NativeSelect>
    </div>
    {chargeType === "rent" && monthlyRentMinor ? <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={prorate} disabled={disabled || command.pending}
        onChange={(event) => { setProrate(event.target.checked); changed(); }} />
      Prorate {formatMinor(monthlyRentMinor, currencyCode)} for part of a month
    </label> : null}
    {prorate ? <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label htmlFor="prorate-from">From</Label>
        <Input id="prorate-from" type="date" value={from} disabled={disabled || command.pending} onChange={(event) => { setFrom(event.target.value); changed(); }} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="prorate-to">Through</Label>
        <Input id="prorate-to" type="date" value={to} disabled={disabled || command.pending} onChange={(event) => { setTo(event.target.value); changed(); }} />
      </div>
      <p className="col-span-2 text-xs text-muted-foreground" aria-live="polite">
        {proration ? `${proration.days} of ${proration.daysInMonth} days = ${formatMinor(proration.amountMinor, currencyCode)}`
          : "Choose two dates in the same month."}
      </p>
    </div> : <div className="space-y-1.5">
      <Label htmlFor="charge-amount">Amount ({currencyCode})</Label>
      <Input id="charge-amount" inputMode="decimal" placeholder="50.00" value={amount} disabled={disabled || command.pending}
        onChange={(event) => { setAmount(event.target.value); changed(); }} />
    </div>}
    <div className="space-y-1.5">
      <Label htmlFor="charge-description">Description the resident will see</Label>
      <Input id="charge-description" maxLength={240} value={description} disabled={disabled || command.pending}
        placeholder={proration ? finalDescription : "Late fee for December rent"} onChange={(event) => { setDescription(event.target.value); changed(); }} />
    </div>
    <div className="space-y-1.5">
      <Label htmlFor="charge-due">Due</Label>
      <Input id="charge-due" type="date" value={dueDate} disabled={disabled || command.pending} onChange={(event) => { setDueDate(event.target.value); changed(); }} />
    </div>
    <Button type="submit" className="w-full" disabled={disabled || command.pending || !amountMinor || finalDescription.length < 3}>
      {command.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      {command.pending ? "Adding…" : amountMinor ? `Add ${formatMinor(amountMinor, currencyCode)} charge` : "Add charge"}
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

export function VoidChargeControl({ organizationId, chargeId, description, amountMinor, currencyCode }: {
  organizationId: string; chargeId: string; description: string; amountMinor: number; currencyCode: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reduceTo, setReduceTo] = useState("");
  const command = useCommand(voidedChargeSchema);
  const replacement = reduceTo.trim() ? toMinor(reduceTo) : null;
  const invalidReplacement = reduceTo.trim() !== "" && (!replacement || replacement >= amountMinor);

  if (!open) {
    return <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)} aria-label={`Void or reduce ${description}`}>
      Void or reduce
    </Button>;
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (invalidReplacement) return;
    await command.run(`/api/v1/charges/${chargeId}/void`, { organizationId, reason: reason.trim(), replacementAmountMinor: replacement },
      (result) => result.replacementChargeId ? `Reduced to ${formatMinor(replacement ?? 0, currencyCode)}.` : "Charge voided.");
  }
  return <form className="mt-3 space-y-2 rounded-lg border bg-muted/30 p-3 text-left" onSubmit={submit} aria-label={`Void or reduce ${description}`}>
    <div className="space-y-1">
      <Label htmlFor={`void-reason-${chargeId}`}>Why</Label>
      <Input id={`void-reason-${chargeId}`} value={reason} maxLength={1000} placeholder="Posted in error"
        onChange={(event) => { setReason(event.target.value); command.reset(); }} />
    </div>
    <div className="space-y-1">
      <Label htmlFor={`void-reduce-${chargeId}`}>Reduce to (leave empty to void all {formatMinor(amountMinor, currencyCode)})</Label>
      <Input id={`void-reduce-${chargeId}`} inputMode="decimal" value={reduceTo} placeholder="Optional"
        onChange={(event) => { setReduceTo(event.target.value); command.reset(); }} aria-invalid={invalidReplacement} />
      {invalidReplacement ? <p className="text-xs text-destructive">Enter an amount below {formatMinor(amountMinor, currencyCode)}.</p> : null}
    </div>
    <div className="flex gap-2">
      <Button type="submit" size="sm" variant="destructive" disabled={command.pending || reason.trim().length < 3 || invalidReplacement}>
        {command.pending ? "Saving…" : replacement ? "Reduce charge" : "Void charge"}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); command.reset(); }}>Cancel</Button>
    </div>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

export function RentChangeForm({ organizationId, tenancyId, currencyCode, currentMinor, changeDates, disabled }: {
  organizationId: string; tenancyId: string; currencyCode: string; currentMinor: number; changeDates: string[]; disabled: boolean;
}) {
  const [amount, setAmount] = useState("");
  const [effectiveOn, setEffectiveOn] = useState(changeDates[1] ?? changeDates[0] ?? "");
  const command = useCommand(rentChangeReceiptSchema);
  const newAmountMinor = toMinor(amount);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!newAmountMinor || !effectiveOn) return;
    const saved = await command.run(`/api/v1/tenancies/${tenancyId}/rent-change`, { organizationId, newAmountMinor, effectiveOn },
      (result) => `Rent becomes ${formatMinor(result.newAmountMinor, currencyCode)} on ${formatDay(result.effectiveOn)}.`);
    if (saved) setAmount("");
  }
  return <form className="space-y-3" onSubmit={submit} aria-label="Change the rent">
    <div className="space-y-1.5">
      <Label htmlFor="rent-new">New rent ({currencyCode})</Label>
      <Input id="rent-new" inputMode="decimal" placeholder={(currentMinor / 100).toFixed(2)} value={amount} disabled={disabled || command.pending}
        onChange={(event) => { setAmount(event.target.value); command.reset(); }} />
    </div>
    <div className="space-y-1.5">
      <Label htmlFor="rent-effective">Starting with the rent due</Label>
      <NativeSelect id="rent-effective" value={effectiveOn} disabled={disabled || command.pending}
        onChange={(event) => { setEffectiveOn(event.target.value); command.reset(); }}>
        {changeDates.map((date) => <option key={date} value={date}>{formatDay(date)}</option>)}
      </NativeSelect>
    </div>
    <p className="text-xs text-muted-foreground">
      Crecy bills the new amount from that date. It does not serve notice: most places require written notice 30 to 90 days
      before a rent increase, so send yours first.
    </p>
    <Button type="submit" variant="outline" className="w-full" disabled={disabled || command.pending || !newAmountMinor || !effectiveOn}>
      {command.pending ? "Saving…" : "Change rent"}
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

/**
 * Two switches staff use when a household's account needs handling with care: stop online checkout
 * (after bounced payments, say) and refuse anything less than what is due today (after a pay-or-quit
 * notice, where taking part of the rent can waive it). The database enforces both on every new payment.
 */
export function PaymentRulesForm({ organizationId, tenancyId, onlinePaymentsAllowed, partialPaymentsAllowed, disabled }: {
  organizationId: string; tenancyId: string; onlinePaymentsAllowed: boolean; partialPaymentsAllowed: boolean; disabled: boolean;
}) {
  const [online, setOnline] = useState(onlinePaymentsAllowed);
  const [partial, setPartial] = useState(partialPaymentsAllowed);
  const [reason, setReason] = useState("");
  const command = useCommand(paymentRulesReceiptSchema);
  const unchanged = online === onlinePaymentsAllowed && partial === partialPaymentsAllowed;
  const changed = () => command.reset();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (unchanged || reason.trim().length < 3) return;
    const saved = await command.run(`/api/v1/tenancies/${tenancyId}/payment-rules`,
      { organizationId, onlinePaymentsAllowed: online, partialPaymentsAllowed: partial, reason: reason.trim() },
      (result) => result.changed ? "Saved. New payments for this tenancy follow these rules now." : "Nothing changed.");
    if (saved) setReason("");
  }

  return <form className="space-y-3" onSubmit={submit} aria-label="Payment rules">
    <label className="flex items-start gap-2 text-sm">
      <input className="mt-1" type="checkbox" checked={online} disabled={disabled || command.pending}
        onChange={(event) => { setOnline(event.target.checked); changed(); }} />
      <span><span className="font-medium">Take online payments</span>
        <span className="block text-xs text-muted-foreground">Off: residents cannot open checkout for this home. Record payments by hand.</span></span>
    </label>
    <label className="flex items-start gap-2 text-sm">
      <input className="mt-1" type="checkbox" checked={partial} disabled={disabled || command.pending}
        onChange={(event) => { setPartial(event.target.checked); changed(); }} />
      <span><span className="font-medium">Take partial payments</span>
        <span className="block text-xs text-muted-foreground">Off: a payment must cover everything due today. Check local law before refusing payment.</span></span>
    </label>
    {!unchanged ? <div className="space-y-1.5">
      <Label htmlFor="payment-rules-reason">Why (kept in the audit trail)</Label>
      <Input id="payment-rules-reason" maxLength={500} value={reason} disabled={disabled || command.pending}
        placeholder="Pay-or-quit notice served" onChange={(event) => { setReason(event.target.value); changed(); }} />
    </div> : null}
    <Button type="submit" size="sm" disabled={disabled || command.pending || unchanged || reason.trim().length < 3}>
      {command.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      Save payment rules
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

/** The days between move-in and the first scheduled rent, billed in one click at the daily rate for that month. */
export function MoveInProrationForm({ organizationId, tenancyId, currencyCode, from, through, monthlyRentMinor, disabled }: {
  organizationId: string; tenancyId: string; currencyCode: string; from: string; through: string; monthlyRentMinor: number; disabled: boolean;
}) {
  const command = useCommand(postedChargeSchema);
  const proration = proratedMinor(monthlyRentMinor, from, through);
  if (!proration) return null;
  const description = `Prorated rent, ${formatDay(from)} to ${formatDay(through)} (${proration.days} of ${proration.daysInMonth} days)`;
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!proration) return;
    await command.run(`/api/v1/tenancies/${tenancyId}/charges`,
      { organizationId, chargeType: "rent", description, amountMinor: proration.amountMinor, dueDate: from },
      (result) => `Billed ${formatMinor(result.amountMinor, currencyCode)} for the first ${proration.days} days.`);
  }
  return <form className="space-y-3" onSubmit={submit} aria-label="Bill the first partial month">
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted-foreground">Days</dt><dd className="text-right">{formatDay(from)} – {formatDay(through)}</dd>
      <dt className="text-muted-foreground">Daily rate</dt>
      <dd className="text-right">{proration.days} of {proration.daysInMonth} days × {formatMinor(monthlyRentMinor, currencyCode)}</dd>
      <dt className="font-medium">Amount</dt><dd data-financial-value className="text-right font-semibold">{formatMinor(proration.amountMinor, currencyCode)}</dd>
    </dl>
    <Button type="submit" className="w-full" disabled={disabled || command.pending || command.outcome?.kind === "done"}>
      {command.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      {command.pending ? "Billing…" : `Bill ${formatMinor(proration.amountMinor, currencyCode)}`}
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

export function AddRecurringChargeForm({ organizationId, tenancyId, currencyCode, defaultFirstDue, disabled }: {
  organizationId: string; tenancyId: string; currencyCode: string; defaultFirstDue: string; disabled: boolean;
}) {
  const [chargeType, setChargeType] = useState<RecurringChargeType>("parking");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [firstDueDate, setFirstDueDate] = useState(defaultFirstDue);
  const [endsOn, setEndsOn] = useState("");
  const command = useCommand(recurringChargeReceiptSchema);
  const amountMinor = toMinor(amount);
  const changed = () => command.reset();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!amountMinor) return;
    const saved = await command.run(`/api/v1/tenancies/${tenancyId}/recurring-charges`,
      { organizationId, chargeType, description: description.trim(), amountMinor, firstDueDate, endsOn: endsOn || null },
      (result) => `${result.description}: ${formatMinor(result.amountMinor, currencyCode)} a month from ${formatDay(result.firstDueDate)}.`);
    if (saved) { setDescription(""); setAmount(""); setEndsOn(""); }
  }

  return <form className="space-y-3" onSubmit={submit} aria-label="Add a monthly charge">
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label htmlFor="recurring-type">Charge for</Label>
        <NativeSelect id="recurring-type" value={chargeType} disabled={disabled || command.pending}
          onChange={(event) => { setChargeType(event.target.value as RecurringChargeType); changed(); }}>
          {recurringChargeTypes.map((type) => <option key={type} value={type}>{tenancyChargeTypeLabels[type]}</option>)}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="recurring-amount">Monthly ({currencyCode})</Label>
        <Input id="recurring-amount" inputMode="decimal" placeholder="75.00" value={amount} disabled={disabled || command.pending}
          onChange={(event) => { setAmount(event.target.value); changed(); }} />
      </div>
    </div>
    <div className="space-y-1.5">
      <Label htmlFor="recurring-description">Description (optional)</Label>
      <Input id="recurring-description" maxLength={120} value={description} disabled={disabled || command.pending}
        placeholder={chargeType === "parking" ? "Parking space 12" : tenancyChargeTypeLabels[chargeType]}
        onChange={(event) => { setDescription(event.target.value); changed(); }} />
    </div>
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label htmlFor="recurring-first">First due</Label>
        <Input id="recurring-first" type="date" value={firstDueDate} disabled={disabled || command.pending}
          onChange={(event) => { setFirstDueDate(event.target.value); changed(); }} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="recurring-ends">Last month (optional)</Label>
        <Input id="recurring-ends" type="date" value={endsOn} min={firstDueDate} disabled={disabled || command.pending}
          onChange={(event) => { setEndsOn(event.target.value); changed(); }} />
      </div>
    </div>
    <p className="text-xs text-muted-foreground">Billed on the same day each month until you end it or the household moves out.</p>
    <Button type="submit" variant="outline" className="w-full" disabled={disabled || command.pending || !amountMinor || !firstDueDate}>
      {command.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      {command.pending ? "Adding…" : amountMinor ? `Add ${formatMinor(amountMinor, currencyCode)} a month` : "Add monthly charge"}
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

export function EndRecurringChargeButton({ organizationId, scheduleId, description }: {
  organizationId: string; scheduleId: string; description: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const command = useCommand(endedRecurringChargeSchema);
  if (!confirming) {
    return <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label={`End ${description}`}>End</Button>;
  }
  return <div className="flex flex-wrap items-center justify-end gap-2">
    <span className="text-xs text-muted-foreground">Stop billing it?</span>
    <Button type="button" size="sm" variant="destructive" disabled={command.pending}
      onClick={() => command.run(`/api/v1/charge-schedules/${scheduleId}/end`, { organizationId }, () => "Ended.")}>
      {command.pending ? "Ending…" : "End charge"}
    </Button>
    <Button type="button" size="sm" variant="ghost" onClick={() => { setConfirming(false); command.reset(); }}>Keep</Button>
    {command.outcome?.kind === "error" ? <p role="alert" className="w-full text-right text-xs text-destructive">{command.outcome.text}</p> : null}
  </div>;
}

/**
 * The automatic late fee. Crecy charges it once per late rent charge, the day after the grace period ends, and
 * never for rent that was due before the rule was saved. State caps are not checked yet, so staff confirm them.
 */
export function LateFeeRuleForm({ organizationId, tenancyId, currencyCode, current, disabled }: {
  organizationId: string; tenancyId: string; currencyCode: string; disabled: boolean;
  current: { kind: "flat" | "percent"; amountMinor: number | null; percentBps: number | null; graceDays: number } | null;
}) {
  const [enabled, setEnabled] = useState(current !== null);
  const [kind, setKind] = useState<"flat" | "percent">(current?.kind ?? "flat");
  const [amount, setAmount] = useState(current?.amountMinor ? (current.amountMinor / 100).toFixed(2) : "");
  const [percent, setPercent] = useState(current?.percentBps ? String(current.percentBps / 100) : "");
  const [grace, setGrace] = useState(String(current?.graceDays ?? 5));
  const [acknowledged, setAcknowledged] = useState(false);
  const command = useCommand(lateFeeRuleReceiptSchema);
  const changed = () => command.reset();
  const amountMinor = toMinor(amount);
  const percentNumber = Number(percent);
  const percentBps = /^\d+(\.\d{1,2})?$/.test(percent.trim()) ? Math.round(percentNumber * 100) : null;
  const graceDays = /^\d{1,2}$/.test(grace.trim()) ? Number(grace) : null;
  const valid = !enabled || (graceDays !== null && graceDays <= 30 && acknowledged
    && (kind === "flat" ? amountMinor !== null && amountMinor >= 100 && amountMinor <= 100_000 : percentBps !== null && percentBps >= 1 && percentBps <= 2000));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!valid) return;
    const body = enabled
      ? { organizationId, kind, amountMinor: kind === "flat" ? amountMinor : null, percentBps: kind === "percent" ? percentBps : null, graceDays, acknowledged }
      : { organizationId, kind: null, amountMinor: null, percentBps: null, graceDays: null, acknowledged: false };
    const saved = await command.run(`/api/v1/tenancies/${tenancyId}/late-fee-rule`, body,
      (result) => !result.changed ? "Nothing changed." : result.kind
        ? `Saved. Applies to rent due from ${formatDay(result.effectiveOn ?? "")}.` : "Late fees are off.");
    if (saved) setAcknowledged(false);
  }

  return <form className="space-y-3" onSubmit={submit} aria-label="Late fee">
    <label className="flex items-start gap-2 text-sm">
      <input className="mt-1" type="checkbox" checked={enabled} disabled={disabled || command.pending}
        onChange={(event) => { setEnabled(event.target.checked); changed(); }} />
      <span><span className="font-medium">Charge a late fee automatically</span>
        <span className="block text-xs text-muted-foreground">Once per late rent charge, the day after the grace period ends.</span></span>
    </label>
    {enabled ? <>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="late-kind">Fee</Label>
          <NativeSelect id="late-kind" value={kind} disabled={disabled || command.pending}
            onChange={(event) => { setKind(event.target.value as "flat" | "percent"); changed(); }}>
            <option value="flat">Flat amount</option>
            <option value="percent">Percent of the rent</option>
          </NativeSelect>
        </div>
        {kind === "flat" ? <div className="space-y-1.5">
          <Label htmlFor="late-amount">Amount ({currencyCode})</Label>
          <Input id="late-amount" inputMode="decimal" placeholder="50.00" value={amount} disabled={disabled || command.pending}
            onChange={(event) => { setAmount(event.target.value); changed(); }} />
        </div> : <div className="space-y-1.5">
          <Label htmlFor="late-percent">Percent</Label>
          <Input id="late-percent" inputMode="decimal" placeholder="5" value={percent} disabled={disabled || command.pending}
            onChange={(event) => { setPercent(event.target.value); changed(); }} />
        </div>}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="late-grace">Grace days after the due date</Label>
        <Input id="late-grace" inputMode="numeric" value={grace} disabled={disabled || command.pending}
          onChange={(event) => { setGrace(event.target.value); changed(); }} />
        {graceDays !== null ? <p className="text-xs text-muted-foreground">
          Rent due on the 1st gets the fee on the {ordinal(graceDays + 2)} if any of it is still unpaid.
        </p> : null}
      </div>
      <label className="flex items-start gap-2 rounded-lg border bg-muted/30 p-3 text-xs">
        <input className="mt-0.5" type="checkbox" checked={acknowledged} disabled={disabled || command.pending}
          onChange={(event) => { setAcknowledged(event.target.checked); changed(); }} />
        <span>The lease allows this fee, and it follows state and local limits on amount and timing. Crecy does not check those limits yet.</span>
      </label>
    </> : null}
    <Button type="submit" size="sm" disabled={disabled || command.pending || !valid}>
      {command.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      Save late fee
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

function ordinal(day: number) {
  const suffix = day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th";
  return `${day}${suffix}`;
}
