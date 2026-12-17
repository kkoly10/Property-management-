"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { PaymentDetail } from "@/lib/data/finance";
import { cashApplicationActorHeader, cashApplicationReceiptSchema, cashApplicationRejectionSchema } from "@/lib/validation/finance";

type CashAction = "apply" | "reverse";
type CashDraft = { reason: string; amountMinor: number } &
  ({ action: "apply"; chargeId: string } | { action: "reverse"; applicationJournalId: string });
type CashOperation = {
  actorId: string; organizationId: string; paymentId: string; expectedVersion: number;
  currencyCode: string; action: CashAction; amountMinor: number; body: string;
};
const rejectionStatuses = new Set([400, 401, 403, 404, 409, 422]);

function toMinor(input: string) {
  const parts = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!parts) return null;
  const amount = Number(parts[1]) * 100 + Number((parts[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function CashApplicationForm({ payment, actorId }: { payment: PaymentDetail; actorId: string | null }) {
  const router = useRouter();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState<CashOperation | null>(null);
  const [success, setSuccess] = useState<{ operation: CashOperation; journalTransactionId: string } | null>(null);
  const [fieldResetId, setFieldResetId] = useState("");
  const hasFreshOptions = Boolean(payment.unappliedTargets?.length || payment.reversibleCashApplications?.length);
  const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: payment.currencyCode });
  const money = (amount: number) => currency.format(amount / 100);
  const inputsDisabled = !actorId || pending || unconfirmed !== null;
  const samePayment = (operation: CashOperation) => operation.actorId === actorId && operation.organizationId === payment.organizationId
    && operation.paymentId === payment.paymentId && operation.currencyCode === payment.currencyCode;
  const visibleSuccess = success && samePayment(success.operation) ? success : null;

  function changed() {
    setError("");
    setSuccess(null);
  }

  async function send(operation: CashOperation, retry: boolean) {
    if (!samePayment(operation) || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    setSuccess(null);
    try {
      const response = await fetch(`/api/v1/payments/${operation.paymentId}/unapplied-cash`, {
        method: "POST",
        headers: { "content-type": "application/json", [cashApplicationActorHeader]: operation.actorId },
        body: operation.body,
      });
      const payload: unknown = await response.json().catch(() => null);
      const receipt = cashApplicationReceiptSchema.safeParse(payload);
      if (response.status === 201 && receipt.success && receipt.data.paymentId === operation.paymentId
        && receipt.data.action === operation.action && receipt.data.amountMinor === operation.amountMinor
        && receipt.data.version === operation.expectedVersion + 1) {
        setSuccess({ operation, journalTransactionId: receipt.data.journalTransactionId });
        setUnconfirmed(null);
        setFieldResetId(receipt.data.journalTransactionId);
        router.refresh();
        return;
      }
      const rejection = cashApplicationRejectionSchema.safeParse(payload);
      if (rejection.success && rejectionStatuses.has(response.status)) {
        setError(rejection.data.error);
        if (!retry) return;
      }
      setUnconfirmed(operation);
    } catch {
      setUnconfirmed(operation);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  async function submit(draft: CashDraft) {
    if (!hasFreshOptions || inputsDisabled || !actorId) return;
    const { action, amountMinor, reason } = draft;
    const body = JSON.stringify({
      organizationId: payment.organizationId, expectedVersion: payment.version, operationKey: crypto.randomUUID(), reason, action,
      ...(action === "apply" ? { allocations: [{ chargeId: draft.chargeId, amountMinor }] } : { applicationJournalId: draft.applicationJournalId }),
    });
    await send({ actorId, organizationId: payment.organizationId, paymentId: payment.paymentId, expectedVersion: payment.version,
      currencyCode: payment.currencyCode, action, amountMinor, body }, false);
  }

  if (!hasFreshOptions && !pending && !unconfirmed && !visibleSuccess) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Unapplied payment</CardTitle>
        {hasFreshOptions ? <CardDescription>{money(payment.unappliedMinor ?? 0)} available to apply.</CardDescription> : null}
      </CardHeader>
      <CardContent>
        {unconfirmed ? <div role="alert" className="mb-4 space-y-2 rounded-md border p-3 text-sm">
          <p className="font-semibold">Allocation outcome unconfirmed</p>
          <p>{samePayment(unconfirmed) ? `Retry the original ${money(unconfirmed.amountMinor)} ${unconfirmed.action === "apply" ? "application" : "reversal"} to recover its result.`
            : "Reopen this payment with the original account and workspace before continuing."}</p>
          {error ? <p>{error}</p> : null}
          <Button type="button" size="sm" variant="outline" disabled={pending || !samePayment(unconfirmed)} onClick={() => send(unconfirmed, true)}>Retry the same allocation change</Button>
        </div> : null}
        {visibleSuccess ? <p role="status" className="mb-4 break-all text-sm text-success">Allocation updated. Journal {visibleSuccess.journalTransactionId}.</p> : null}
        {hasFreshOptions ? <CashApplicationFields
          key={[actorId, payment.organizationId, payment.version, fieldResetId].join(":")}
          payment={payment} money={money} disabled={inputsDisabled} pending={pending} error={unconfirmed ? "" : error}
          onEdit={changed} onSubmit={submit}
        /> : pending && !unconfirmed ? <p role="status" className="text-sm">Checking the allocation outcome…</p> : null}
      </CardContent>
    </Card>
  );
}

// Editable fields belong to the current review. The parent keeps only already-submitted recovery across versions.
function CashApplicationFields({ payment, money, disabled, pending, error, onEdit, onSubmit }: {
  payment: PaymentDetail; money: (amount: number) => string; disabled: boolean; pending: boolean; error: string;
  onEdit: () => void; onSubmit: (draft: CashDraft) => Promise<void>;
}) {
  const [selectedAction, setAction] = useState<CashAction>(payment.unappliedTargets?.length ? "apply" : "reverse");
  const [chargeId, setChargeId] = useState("");
  const [journalId, setJournalId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const targets = payment.unappliedTargets ?? [];
  const applications = payment.reversibleCashApplications ?? [];
  const selectedActionAvailable = selectedAction === "apply" ? targets.length > 0 : applications.length > 0;
  const action = selectedActionAvailable ? selectedAction : targets.length ? "apply" : "reverse";
  const selected = targets.find((target) => target.chargeId === chargeId);
  const reversing = applications.find((application) => application.journalId === journalId);
  const amountMinor = toMinor(amount);
  const validAllocation = selected && amountMinor && amountMinor <= Math.min(selected.availableMinor, payment.unappliedMinor ?? 0);
  const valid = reason.trim().length >= 3 && (action === "apply" ? Boolean(validAllocation) : Boolean(reversing));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !valid) return;
    if (action === "apply" && validAllocation && amountMinor) {
      await onSubmit({ action, chargeId, amountMinor, reason });
    }
    if (action === "reverse" && reversing) {
      await onSubmit({ action, applicationJournalId: reversing.journalId, amountMinor: reversing.amountMinor, reason });
    }
  }

  return (
    <form className="space-y-4" onSubmit={submit}>
      <div className="space-y-2">
        <Label htmlFor="cash-action">Action</Label>
        <NativeSelect id="cash-action" value={action} disabled={disabled} onChange={(event) => { setAction(event.target.value === "reverse" ? "reverse" : "apply"); onEdit(); }}>
          {targets.length > 0 ? <option value="apply">Apply to a charge</option> : null}
          {applications.length > 0 ? <option value="reverse">Reverse an application</option> : null}
        </NativeSelect>
      </div>
      {action === "apply" ? <>
        <div className="space-y-2">
          <Label htmlFor="cash-charge">Charge</Label>
          <NativeSelect id="cash-charge" value={chargeId} disabled={disabled} required onChange={(event) => { setChargeId(event.target.value); onEdit(); }}>
            <option value="">Select a charge</option>
            {targets.map((target) => <option key={target.chargeId} value={target.chargeId}>{target.description} · {money(target.availableMinor)} available</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="cash-amount">Amount ({payment.currencyCode})</Label>
          <Input id="cash-amount" inputMode="decimal" value={amount} disabled={disabled} required onChange={(event) => { setAmount(event.target.value); onEdit(); }} />
        </div>
      </> : <div className="space-y-2">
        <Label htmlFor="cash-journal">Application to reverse</Label>
        <NativeSelect id="cash-journal" value={journalId} disabled={disabled} required onChange={(event) => { setJournalId(event.target.value); onEdit(); }}>
          <option value="">Select an application</option>
          {applications.map((application) => <option key={application.journalId} value={application.journalId}>{money(application.amountMinor)} · {new Date(application.postedAt).toLocaleDateString()} · {application.reason}</option>)}
        </NativeSelect>
      </div>}
      <div className="space-y-2">
        <Label htmlFor="cash-reason">Reason</Label>
        <Input id="cash-reason" value={reason} disabled={disabled} required minLength={3} maxLength={1000} onChange={(event) => { setReason(event.target.value); onEdit(); }} />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" disabled={!valid || disabled}>{pending ? "Saving…" : action === "apply" ? "Apply payment" : "Reverse application"}</Button>
    </form>
  );
}
