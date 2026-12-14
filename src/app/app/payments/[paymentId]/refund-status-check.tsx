"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { providerRefundReceiptSchema } from "@/lib/validation/finance";

const messages = {
  pending: "Stripe confirmed the refund is still pending.",
  succeeded: "Stripe confirmed the refund succeeded.",
  failed: "Stripe confirmed the refund failed.",
  canceled: "Stripe confirmed the refund was canceled.",
};
const unconfirmed = "The refund outcome is still unconfirmed. You can check Stripe status again.";
const rejection = z.object({ code: z.string().optional(), error: z.string().min(1) });
const scopedStatuses = new Set([401, 403, 404, 409, 503]);
type Feedback = { status: keyof typeof messages } | { error: string };

export function RefundStatusCheck({ paymentId, refundId, organizationId, actorId, canCheck }: {
  paymentId: string;
  refundId: string;
  organizationId: string;
  actorId: string;
  canCheck: boolean;
}) {
  const router = useRouter();
  const request = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const available = canCheck && (!feedback || "error" in feedback || feedback.status === "pending");

  useEffect(() => () => request.current?.abort(), []);

  async function check() {
    if (!available || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setFeedback(null);
    try {
      const response = await fetch(`/api/v1/payments/${paymentId}/refunds/${refundId}/reconcile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, expectedActorId: actorId }),
        signal: controller.signal,
      });
      const data: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const refusal = rejection.safeParse(data);
        const message = refusal.success && refusal.data.code !== "REFUND_PROVIDER_OUTCOME_UNCONFIRMED"
          && scopedStatuses.has(response.status) ? refusal.data.error : unconfirmed;
        setFeedback({ error: message });
        return;
      }
      const receipt = providerRefundReceiptSchema.safeParse(data);
      if (receipt.success && receipt.data.paymentId === paymentId && receipt.data.refundId === refundId) {
        const status = receipt.data.refundStatus;
        if ((response.status === 202 && status === "pending")
          || (response.status === 200 && (status === "succeeded" || status === "failed" || status === "canceled"))) {
          setFeedback({ status });
          router.refresh();
          return;
        }
      }
      setFeedback({ error: unconfirmed });
    } catch {
      if (!controller.signal.aborted) setFeedback({ error: unconfirmed });
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setChecking(false);
      }
    }
  }

  if (!available && !feedback) return null;
  return <div className="mt-3 space-y-2">
    {available ? <Button type="button" size="sm" variant="outline" disabled={checking} onClick={() => void check()}>
      {checking ? "Checking Stripe status…" : "Check Stripe status"}
    </Button> : null}
    {feedback && ("error" in feedback
      ? <p role="alert" className="text-sm text-destructive">{feedback.error}</p>
      : <p role="status" className="text-sm">{messages[feedback.status]}</p>)}
  </div>;
}
