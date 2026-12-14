"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, RotateCcw, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PaymentDetail } from "@/lib/data/finance";
import { providerRefundFailureSchema, providerRefundReceiptSchema, providerRefundReconciliationSchema } from "@/lib/validation/finance";

type RefundOperation = {
  paymentId: string; organizationId: string; actorId: string; key: string; body: string; unconfirmed: boolean;
};
type SubmissionError = { kind: "rejected" | "unconfirmed"; message?: string }
  | { kind: "reconcile"; message: string; refundId: string };
const rejectionSchema = z.object({ code: z.string(), error: z.string().min(1) });
const definitiveResponses = new Map([
  [400, ["INVALID_REQUEST"]], [401, ["AUTHENTICATION_REQUIRED"]], [403, ["FORBIDDEN"]], [404, ["PAYMENT_NOT_FOUND"]],
  [409, ["REVIEW_SCOPE_CHANGED", "IDEMPOTENCY_CONFLICT", "PAYMENT_CHANGED"]],
  [422, ["REFUND_EXCEEDS_AVAILABLE", "MANUAL_PAYMENT", "PAYMENT_NOT_REFUNDABLE"]],
]);

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount / 100);
const toMinor = (value: string) => {
  const amount = Number(value);
  const minor = Math.round(amount * 100);
  return Number.isFinite(amount) && Number.isSafeInteger(minor) ? minor : null;
};

export function RefundForm({ payment, actorId, disabled }: { payment: PaymentDetail; actorId: string | null; disabled: boolean }) {
  const router = useRouter();
  const [amount, setAmount] = useState((payment.refundableMinor / 100).toFixed(2));
  const [reason, setReason] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<SubmissionError | null>(null);
  const [result, setResult] = useState<z.infer<typeof providerRefundReceiptSchema> | null>(null);
  const [operation, setOperation] = useState<RefundOperation | null>(null);
  const matchesScope = !operation || (operation.paymentId === payment.paymentId
    && operation.organizationId === payment.organizationId && operation.actorId === actorId);

  function changed() {
    setOperation(null);
    setReviewing(false);
    setResult(null);
    setError(null);
  }

  async function confirm(submitted: RefundOperation) {
    setPending(true);
    setError(null);
    const markUnconfirmed = (message?: string) => {
      setOperation({ ...submitted, unconfirmed: true });
      setError({ kind: "unconfirmed", message });
    };
    try {
      const response = await fetch(`/api/v1/payments/${submitted.paymentId}/refunds`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": submitted.key },
        body: submitted.body,
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        const reconciliation = providerRefundReconciliationSchema.safeParse(body);
        if (response.status === 409 && reconciliation.success && reconciliation.data.paymentId === submitted.paymentId) {
          setOperation({ ...submitted, unconfirmed: true });
          setError({ kind: "reconcile", message: reconciliation.data.error, refundId: reconciliation.data.refundId });
          router.refresh();
          return;
        }
        const failed = providerRefundFailureSchema.safeParse(body);
        const rejection = rejectionSchema.safeParse(body);
        if ((response.status === 422 && failed.success && failed.data.paymentId === submitted.paymentId)
          || (!submitted.unconfirmed && rejection.success && definitiveResponses.get(response.status)?.includes(rejection.data.code))) {
          changed();
          setError({ kind: "rejected", message: rejection.success ? rejection.data.error : undefined });
        } else {
          markUnconfirmed(rejection.success ? rejection.data.error : undefined);
        }
        return;
      }
      const receipt = providerRefundReceiptSchema.safeParse(body);
      if (!receipt.success || receipt.data.paymentId !== submitted.paymentId
        || !((response.status === 200 && receipt.data.refundStatus === "succeeded")
          || (response.status === 202 && receipt.data.refundStatus === "pending"))) {
        markUnconfirmed();
        return;
      }
      setResult(receipt.data);
      router.refresh();
    } catch {
      markUnconfirmed();
    } finally {
      setPending(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || pending || !actorId || !matchesScope || error?.kind === "reconcile") return;
    if (operation) {
      if (payment.canRefund || operation.unconfirmed) await confirm(operation);
      return;
    }
    if (!payment.canRefund) return;
    const amountMinor = toMinor(amount);
    if (!amountMinor || amountMinor < 1 || amountMinor > payment.refundableMinor) {
      setError({ kind: "rejected", message: `Enter an amount up to ${money(payment.refundableMinor, payment.currencyCode)}.` });
      return;
    }
    const key = crypto.randomUUID();
    setOperation({ paymentId: payment.paymentId, organizationId: payment.organizationId, actorId, key, unconfirmed: false,
      body: JSON.stringify({ organizationId: payment.organizationId, expectedActorId: actorId, amountMinor, reason,
        expectedStatus: payment.status, expectedVersion: payment.version, idempotencyKey: key }) });
    setReviewing(true);
    setError(null);
  }

  if (!matchesScope) return <Alert variant="warning"><AlertTitle>Refund review unavailable</AlertTitle><AlertDescription>Reopen this payment with the original account and workspace before continuing.</AlertDescription></Alert>;
  if (result) return <Alert variant={result.refundStatus === "succeeded" ? "default" : "warning"} className={result.refundStatus === "succeeded" ? "border-[#abefc6] bg-[#ecfdf3] text-success" : undefined}><CheckCircle2 className="h-5 w-5" /><AlertTitle>{result.refundStatus === "succeeded" ? "Refund completed" : "Refund pending"}</AlertTitle><AlertDescription>{result.refundStatus === "succeeded" ? "Stripe confirmed the refund and Crecy posted the corrective journal." : "Stripe accepted the refund. The receivable will reopen only after a signed success event."}</AlertDescription></Alert>;

  const unconfirmed = error?.kind === "unconfirmed";
  const locked = disabled || pending || !payment.canRefund || unconfirmed || error?.kind === "reconcile";
  return <form onSubmit={submit} className="space-y-5">
    <Card><CardHeader><CardTitle>Refund provider payment</CardTitle><CardDescription>Refunds return funds through the connected Stripe account and preserve the original journal.</CardDescription></CardHeader><CardContent className="space-y-4">
      <div className="rounded-lg border bg-muted/30 p-4"><p className="text-sm text-muted-foreground">Refundable balance</p><p className="mt-1 font-mono text-2xl font-semibold">{money(payment.refundableMinor, payment.currencyCode)}</p></div>
      <div className="space-y-2"><Label htmlFor="refund-amount">Refund amount</Label><Input id="refund-amount" required inputMode="decimal" value={amount} disabled={locked} onChange={(event) => { setAmount(event.target.value); changed(); }} /></div>
      <div className="space-y-2"><Label htmlFor="refund-reason">Reason</Label><Input id="refund-reason" required minLength={3} maxLength={1000} placeholder="Why funds are being returned" value={reason} disabled={locked} onChange={(event) => { setReason(event.target.value); changed(); }} /></div>
      {reviewing && !unconfirmed && error?.kind !== "reconcile" ? <Alert variant="warning"><ShieldCheck className="h-5 w-5" /><AlertTitle>Final confirmation</AlertTitle><AlertDescription>This sends {money(toMinor(amount) ?? 0, payment.currencyCode)} through Stripe. Crecy posts a corrective journal and reopens the corresponding receivable only after provider success.</AlertDescription></Alert> : null}
      {error?.kind === "rejected" ? <Alert variant="destructive"><AlertTitle>Refund stopped</AlertTitle><AlertDescription>{error.message}</AlertDescription></Alert> : null}
      {unconfirmed ? <Alert variant="warning"><AlertTitle>Refund outcome unconfirmed</AlertTitle><AlertDescription>Keep this page open to retry the original request.{error.message ? ` ${error.message}` : ""}</AlertDescription></Alert> : null}
      {error?.kind === "reconcile" ? <Alert variant="warning"><AlertTitle>Refund needs reconciliation</AlertTitle><AlertDescription><p>{error.message}</p><a href={`#payment-refund-${error.refundId}`} className="font-medium underline">View recorded refund</a></AlertDescription></Alert> : null}
      {!payment.canRefund && !unconfirmed && error?.kind !== "reconcile" ? <Alert variant="info"><AlertTitle>No refund available</AlertTitle><AlertDescription>This payment has no remaining provider amount eligible for refund.</AlertDescription></Alert> : null}
      {error?.kind !== "reconcile" ? <Button className="w-full" size="lg" disabled={disabled || !actorId || pending || (!payment.canRefund && !unconfirmed)}>{pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}{pending ? "Sending refund…" : unconfirmed ? "Retry refund confirmation" : reviewing ? "Confirm refund" : "Review refund"}</Button> : null}
    </CardContent></Card>
  </form>;
}
