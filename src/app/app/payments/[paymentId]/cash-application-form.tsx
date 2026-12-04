"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { PaymentDetail } from "@/lib/data/finance";

function toMinor(input: string) {
  const parts = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!parts) return null;
  const amount = Number(parts[1]) * 100 + Number((parts[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function CashApplicationForm({ payment }: { payment: PaymentDetail }) {
  const router = useRouter();
  const operation = useRef<string | null>(null);
  const [action, setAction] = useState<"apply" | "reverse">(payment.unappliedTargets?.length ? "apply" : "reverse");
  const [chargeId, setChargeId] = useState("");
  const [journalId, setJournalId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const targets = payment.unappliedTargets ?? [];
  const applications = payment.reversibleCashApplications ?? [];
  const selected = targets.find((target) => target.chargeId === chargeId);
  const amountMinor = toMinor(amount);
  const validAllocation = selected && amountMinor && amountMinor <= Math.min(selected.availableMinor, payment.unappliedMinor ?? 0);
  const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: payment.currencyCode });
  const money = (amount: number) => currency.format(amount / 100);
  const valid = reason.trim().length >= 3 && (action === "apply" ? Boolean(validAllocation) : applications.some((app) => app.journalId === journalId));

  function changed() {
    operation.current = null;
    setError("");
    setSuccess(false);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || pending) return;
    operation.current ??= crypto.randomUUID();
    setPending(true);
    setError("");
    try {
      const response = await fetch(`/api/v1/payments/${payment.paymentId}/unapplied-cash`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId: payment.organizationId,
          expectedVersion: payment.version,
          operationKey: operation.current,
          reason,
          action,
          ...(action === "apply" ? { allocations: [{ chargeId, amountMinor }] } : { applicationJournalId: journalId }),
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        setError(result?.error ?? "The cash allocation could not be saved. Try again.");
        return;
      }
      setSuccess(true);
      setAmount("");
      setReason("");
      setChargeId("");
      setJournalId("");
      operation.current = null;
      router.refresh();
    } catch {
      setError("Could not reach Crecy. Retry to check whether this allocation was saved.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Unapplied payment</CardTitle>
        <CardDescription>{money(payment.unappliedMinor ?? 0)} available to apply.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={submit}>
          <div className="space-y-2">
            <Label htmlFor="cash-action">Action</Label>
            <NativeSelect id="cash-action" value={action} disabled={pending} onChange={(event) => { setAction(event.target.value === "reverse" ? "reverse" : "apply"); changed(); }}>
              {targets.length > 0 ? <option value="apply">Apply to a charge</option> : null}
              {applications.length > 0 ? <option value="reverse">Reverse an application</option> : null}
            </NativeSelect>
          </div>
          {action === "apply" ? <>
            <div className="space-y-2">
              <Label htmlFor="cash-charge">Charge</Label>
              <NativeSelect id="cash-charge" value={chargeId} disabled={pending} required onChange={(event) => { setChargeId(event.target.value); changed(); }}>
                <option value="">Select a charge</option>
                {targets.map((target) => <option key={target.chargeId} value={target.chargeId}>{target.description} · {money(target.availableMinor)} available</option>)}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="cash-amount">Amount ({payment.currencyCode})</Label>
              <Input id="cash-amount" inputMode="decimal" value={amount} disabled={pending} required onChange={(event) => { setAmount(event.target.value); changed(); }} />
            </div>
          </> : <div className="space-y-2">
            <Label htmlFor="cash-journal">Application to reverse</Label>
            <NativeSelect id="cash-journal" value={journalId} disabled={pending} required onChange={(event) => { setJournalId(event.target.value); changed(); }}>
              <option value="">Select an application</option>
              {applications.map((application) => <option key={application.journalId} value={application.journalId}>{money(application.amountMinor)} · {new Date(application.postedAt).toLocaleDateString()} · {application.reason}</option>)}
            </NativeSelect>
          </div>}
          <div className="space-y-2">
            <Label htmlFor="cash-reason">Reason</Label>
            <Input id="cash-reason" value={reason} disabled={pending} required minLength={3} maxLength={1000} onChange={(event) => { setReason(event.target.value); changed(); }} />
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {success ? <p role="status" className="text-sm text-success">Allocation updated.</p> : null}
          <Button type="submit" disabled={!valid || pending}>{pending ? "Saving…" : action === "apply" ? "Apply payment" : "Reverse application"}</Button>
        </form>
      </CardContent>
    </Card>
  );
}
