"use client";

import { useRef, useState, type ReactNode } from "react";
import { CreditCard, Landmark, LoaderCircle, LockKeyhole, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { ResidentPaymentRetryContext, ResidentPaymentSessionOption } from "@/lib/data/finance";
import { livingPaymentCopy, paymentAuthorization, spanishCheckoutErrors } from "./payment-copy";

type Method = "card" | "bank";
type SessionResponse = { checkoutUrl?: string; error?: string; code?: string };
const toMinor = (value: string) => { const number = Number(value); return Number.isFinite(number) && Number.isSafeInteger(Math.round(number * 100)) ? Math.round(number * 100) : null; };
const toMajor = (amountMinor: number) => (amountMinor / 100).toFixed(2);
const balanceOf = (option?: ResidentPaymentSessionOption) => option?.charges.reduce((total, charge) => total + charge.remainingMinor, 0) ?? 0;

/**
 * Spread a payment across open charges oldest-due first, never past a charge's remaining amount.
 * Any amount left over stays unallocated, so an overpayment is caught before checkout instead of
 * being silently dropped.
 */
function oldestFirst(option: ResidentPaymentSessionOption | undefined, amountMinor: number | null) {
  let left = amountMinor && amountMinor > 0 ? amountMinor : 0;
  const ordered = [...(option?.charges ?? [])].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  return Object.fromEntries(ordered.flatMap((charge) => {
    const applied = Math.min(left, charge.remainingMinor);
    left -= applied;
    return applied > 0 ? [[charge.chargeId, toMajor(applied)]] : [];
  }));
}

function PaymentStep({
  number,
  title,
  description,
  children,
}: {
  number: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-5 border-b px-5 py-6 last:border-b-0 sm:grid-cols-[42px_minmax(0,1fr)] sm:px-6">
      <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--brand)]/25 bg-[var(--brand-subtle)] text-xs font-semibold text-[var(--brand-strong)]">
        {number}
      </div>
      <div className="min-w-0">
        <h2 className="text-base font-semibold tracking-[-0.015em]">{title}</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">{description}</p>
        <div className="mt-5">{children}</div>
      </div>
    </section>
  );
}

export function ResidentPaymentForm({ options, retry, disabled, locale = "en-US" }: {
  options: ResidentPaymentSessionOption[]; retry?: ResidentPaymentRetryContext; disabled: boolean; locale?: AuthEntryLocale;
}) {
  const copy = livingPaymentCopy[locale];
  const spanish = locale === "es-MX";
  const money = (amount: number, currency: string) => new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount / 100);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  function dueDate(value: string) {
    if (!spanish) return value;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) ? dateFormat.format(date) : value;
  }
  const initialOption = options.find((option) => option.tenancyId === retry?.tenancyId) ?? options[0];
  const initialAllocations = Object.fromEntries((retry?.allocations ?? []).flatMap((allocation) => {
    const charge = initialOption?.charges.find((candidate) => candidate.chargeId === allocation.chargeId);
    const availableMinor = Math.min(allocation.amountMinor, charge?.remainingMinor ?? 0);
    return availableMinor > 0 ? [[allocation.chargeId, toMajor(availableMinor)]] : [];
  }));
  const initialAmountMinor = Object.values(initialAllocations).reduce((total, value) => total + (toMinor(value) ?? 0), 0);
  const initialMethod = retry && initialOption?.availableMethods.includes(retry.method) ? retry.method : initialOption?.availableMethods[0] ?? "card";
  const [tenancyId, setTenancyId] = useState(initialOption?.tenancyId ?? "");
  const selected = options.find((option) => option.tenancyId === tenancyId);
  const initialBalanceMinor = balanceOf(initialOption);
  const [amount, setAmount] = useState(initialAmountMinor > 0 ? toMajor(initialAmountMinor)
    : initialBalanceMinor > 0 ? toMajor(initialBalanceMinor) : "");
  // A retry restores the exact split the resident chose last time; otherwise the payment is applied
  // oldest-due first and the per-charge split is an opt-in.
  const [customizing, setCustomizing] = useState(initialAmountMinor > 0);
  const [customAllocations, setAllocations] = useState<Record<string, string>>(initialAllocations);
  const [method, setMethod] = useState<Method>(initialMethod);
  const [authorized, setAuthorized] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotencyKey = useRef<string | null>(null);
  const amountMinor = toMinor(amount);
  const balanceMinor = balanceOf(selected);
  const allocations = customizing ? customAllocations : oldestFirst(selected, amountMinor);
  const parsedAllocations = Object.entries(allocations).flatMap(([chargeId, value]) => {
    const allocationMinor = toMinor(value);
    return allocationMinor && allocationMinor > 0 ? [{ chargeId, amountMinor: allocationMinor }] : [];
  });
  const allocatedMinor = parsedAllocations.reduce((total, allocation) => total + allocation.amountMinor, 0);
  // Staff can pause online payments or require everything due today in one payment for a home.
  // The database refuses either way; these only explain it before checkout.
  const onlinePaused = selected?.onlinePaymentsAllowed === false;
  const methods = onlinePaused ? [] : selected?.availableMethods ?? [];
  const minimumMinor = selected?.partialPaymentsAllowed === false ? selected.dueNowMinor ?? 0 : 0;

  function changed() {
    idempotencyKey.current = null;
    setReviewing(false);
    setError(null);
  }

  function selectTenancy(nextTenancyId: string) {
    const next = options.find((option) => option.tenancyId === nextTenancyId);
    const nextBalanceMinor = balanceOf(next);
    setTenancyId(nextTenancyId);
    setAmount(nextBalanceMinor > 0 ? toMajor(nextBalanceMinor) : "");
    setAllocations({});
    setCustomizing(false);
    setMethod(next?.availableMethods[0] ?? "card");
    setAuthorized(false);
    changed();
  }

  function toggleCustomizing() {
    // Opening the split starts from the oldest-first split the resident was already looking at.
    if (!customizing) setAllocations(oldestFirst(selected, amountMinor));
    setCustomizing(!customizing);
    changed();
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || disabled) return;
    if (onlinePaused) {
      setError(copy.onlinePausedDetail);
      return;
    }
    if (minimumMinor > 0 && (!amountMinor || amountMinor < minimumMinor)) {
      setError(copy.fullAmountRequired(money(minimumMinor, selected.currencyCode)));
      return;
    }
    if (!customizing && amountMinor && amountMinor > balanceMinor) {
      setError(copy.overBalance(money(balanceMinor, selected.currencyCode)));
      return;
    }
    if (!amountMinor || amountMinor !== allocatedMinor) {
      setError(copy.allocationError);
      return;
    }
    if (parsedAllocations.some((allocation) => allocation.amountMinor > (selected.charges.find((charge) => charge.chargeId === allocation.chargeId)?.remainingMinor ?? 0))) {
      setError(copy.excess);
      return;
    }
    if (!methods.includes(method)) {
      setError(copy.methodError);
      return;
    }
    if (!authorized) {
      setError(copy.acceptAuthorization);
      return;
    }
    if (!reviewing) {
      setReviewing(true);
      setError(null);
      return;
    }

    setPending(true);
    setError(null);
    idempotencyKey.current ??= crypto.randomUUID();
    try {
      const response = await fetch("/api/v1/resident-payment-sessions", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey.current },
        body: JSON.stringify({
          tenancyId,
          amountMinor,
          currencyCode: selected.currencyCode,
          allocationPreference: parsedAllocations,
          methodPreference: method,
          returnUrl: `${window.location.origin}/payments/new`,
        }),
      });
      const body = await response.json() as SessionResponse;
      if (!response.ok || !body.checkoutUrl) {
        if (response.status !== 503) idempotencyKey.current = null;
        setError(spanish ? spanishCheckoutErrors.get(body.code ?? "") ?? copy.checkoutError : body.error ?? copy.checkoutError);
        setPending(false);
        return;
      }
      window.location.assign(body.checkoutUrl);
    } catch (caught) {
      setError(!spanish && caught instanceof Error ? caught.message : copy.checkoutError);
      setPending(false);
    }
  }

  if (!options.length) {
    return (
      <Alert variant="warning">
        <Landmark aria-hidden="true" className="h-5 w-5" />
        <AlertTitle>{copy.noCharges}</AlertTitle>
        <AlertDescription>{copy.noChargesDetail}</AlertDescription>
      </Alert>
    );
  }

  return (
    <form className="space-y-5" onSubmit={submit}>
      <div className="overflow-hidden rounded-[1.1rem] border bg-card shadow-[0_1px_2px_rgba(16,24,40,.03)]">
        <PaymentStep
          number="01"
          title={copy.amounts}
          description={customizing ? copy.amountsCustomDetail : copy.amountsDetail}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="resident-payment-tenancy">{copy.homeSelect}</Label>
              <NativeSelect id="resident-payment-tenancy" value={tenancyId} disabled={disabled || pending} onChange={(event) => selectTenancy(event.target.value)}>
                {options.map((option) => <option key={option.tenancyId} value={option.tenancyId}>
                  {copy.homeLabel(option.propertyName, option.unitCode)}{option.tenancyStatus === "closed" ? ` · ${copy.former}` : ""}
                </option>)}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="resident-payment-amount">{copy.amount(selected?.currencyCode ?? "")}</Label>
              <Input id="resident-payment-amount" required inputMode="decimal" placeholder="500.00" value={amount} disabled={disabled || pending} aria-describedby={minimumMinor > 0 ? "resident-payment-minimum" : undefined} onChange={(event) => { setAmount(event.target.value); changed(); }} />
              {minimumMinor > 0 && selected ? <p id="resident-payment-minimum" className="text-xs leading-5 text-muted-foreground">{copy.fullAmountRequired(money(minimumMinor, selected.currencyCode))}</p> : null}
            </div>
          </div>

          <div className="mt-5 overflow-hidden rounded-xl border">
            <div className="hidden grid-cols-[minmax(0,1fr)_120px] border-b bg-[var(--surface-subtle)] px-4 py-2.5 text-xs font-medium text-muted-foreground sm:grid">
              <span>{copy.openCharge}</span>
              <span>{copy.apply}</span>
            </div>
            <div className="divide-y">
              {selected?.charges.map((charge) => (
                <div key={charge.chargeId} className="grid gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_120px] sm:items-center">
                  <div>
                    <p className="text-sm font-semibold">{charge.description}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{copy.chargeDue(dueDate(charge.dueDate), money(charge.remainingMinor, selected.currencyCode))}</p>
                  </div>
                  {customizing ? (
                    <div>
                      <Label className="mb-2 block text-xs font-medium text-muted-foreground sm:sr-only" htmlFor={`resident-allocation-${charge.chargeId}`}>{copy.applyTo(charge.description)}</Label>
                      <Input id={`resident-allocation-${charge.chargeId}`} inputMode="decimal" placeholder="0.00" value={customAllocations[charge.chargeId] ?? ""} disabled={disabled || pending} onChange={(event) => { setAllocations((current) => ({ ...current, [charge.chargeId]: event.target.value })); changed(); }} />
                    </div>
                  ) : (
                    <p className="text-sm sm:text-right">
                      <span className="sr-only sm:hidden">{copy.applyTo(charge.description)}: </span>
                      <span data-financial-value className="font-semibold">{money(toMinor(allocations[charge.chargeId] ?? "0") ?? 0, selected.currencyCode)}</span>
                    </p>
                  )}
                </div>
              ))}
            </div>
            <div className="flex justify-between border-t bg-[var(--brand-subtle)] px-4 py-3 text-sm">
              <span className="text-muted-foreground">{copy.allocated}</span>
              <span data-financial-value className="font-semibold">{money(allocatedMinor, selected?.currencyCode ?? "USD")} / {money(amountMinor ?? 0, selected?.currencyCode ?? "USD")}</span>
            </div>
          </div>
          <Button type="button" variant="ghost" size="sm" className="mt-2 -ml-2 text-primary" disabled={disabled || pending} aria-expanded={customizing} onClick={toggleCustomizing}>
            {customizing ? copy.useOldestFirst : copy.changeSplit}
          </Button>
        </PaymentStep>

        <PaymentStep
          number="02"
          title={copy.method}
          description={copy.methodDetail}
        >
          <div className="divide-y overflow-hidden rounded-xl border">
            {methods.map((availableMethod) => {
              const Icon = availableMethod === "card" ? CreditCard : Landmark;
              const active = method === availableMethod;
              return (
                <label key={availableMethod} className={`grid cursor-pointer grid-cols-[auto_24px_minmax(0,1fr)] items-start gap-3 px-4 py-4 transition-colors ${active ? "bg-[var(--brand-subtle)]" : "bg-card hover:bg-muted/30"}`}>
                  <input className="mt-1" type="radio" name="payment-method" value={availableMethod} checked={active} disabled={disabled || pending} onChange={() => { setMethod(availableMethod); changed(); }} />
                  <Icon aria-hidden="true" className={`mt-0.5 h-5 w-5 ${active ? "text-primary" : "text-muted-foreground"}`} />
                  <span>
                    <span className="block text-sm font-semibold">{availableMethod === "card" ? copy.card : copy.bank}</span>
                    <span className="mt-1 block text-xs leading-5 text-muted-foreground">{availableMethod === "card" ? copy.cardDetail : copy.bankDetail}</span>
                  </span>
                </label>
              );
            })}
          </div>

          {selected && onlinePaused ? (
            <Alert className="mt-4" variant="warning">
              <Landmark aria-hidden="true" className="h-5 w-5" />
              <AlertTitle>{copy.onlinePaused}</AlertTitle>
              <AlertDescription>{copy.onlinePausedDetail}</AlertDescription>
            </Alert>
          ) : selected && !methods.length ? (
            <Alert className="mt-4" variant="warning">
              <Landmark aria-hidden="true" className="h-5 w-5" />
              <AlertTitle>{copy.onlineUnavailable}</AlertTitle>
              <AlertDescription>{copy.onlineUnavailableDetail}</AlertDescription>
            </Alert>
          ) : null}
        </PaymentStep>

        <PaymentStep
          number="03"
          title={copy.authorization}
          description={spanish ? copy.authorizationEnglish : paymentAuthorization.description}
        >
          {spanish ? <p lang="en-US" className="mb-3 text-sm text-muted-foreground">{paymentAuthorization.description}</p> : null}
          <label className="flex items-start gap-3 rounded-xl bg-[var(--surface-subtle)] p-4 text-sm leading-6">
            <input className="mt-1.5" type="checkbox" checked={authorized} disabled={disabled || pending} onChange={(event) => { setAuthorized(event.target.checked); changed(); }} />
            <span lang="en-US">{paymentAuthorization.consent}</span>
          </label>
          <p lang="en-US" className="mt-4 flex items-center gap-2 text-xs leading-5 text-muted-foreground">
            <LockKeyhole aria-hidden="true" className="h-4 w-4" />
            {paymentAuthorization.credentials}
          </p>
        </PaymentStep>
      </div>

      {reviewing ? (
        <Alert variant="warning">
          <ShieldCheck aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.review}</AlertTitle>
          <AlertDescription>{copy.reviewDetail(money(amountMinor ?? 0, selected?.currencyCode ?? "USD"))}</AlertDescription>
        </Alert>
      ) : null}

      {error ? <Alert variant="destructive"><AlertTitle>{copy.stopped}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}

      <Button className="w-full" size="lg" disabled={disabled || pending || !methods.length}>
        {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <LockKeyhole aria-hidden="true" className="h-4 w-4" />}
        {pending ? copy.opening : reviewing ? copy.continue : copy.reviewAction}
      </Button>
    </form>
  );
}
