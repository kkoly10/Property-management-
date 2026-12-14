"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { updateVendorSettlement, type VendorSettlementReceipt } from "@/lib/operations/vendor-settlement-action";

type Submission = Omit<VendorSettlementReceipt, "settlementId"> & { settlementId?: string; form: FormData };
type Feedback = { status: "idle" } | { status: "rejected"; message: string }
  | { status: "unconfirmed"; submission: Submission; rejection?: string }
  | { status: "confirmed"; receipt: VendorSettlementReceipt };
const receiptId = z.uuid();

export function VendorSettlementForm({ organizationId, workOrderId, requestId, actorId, costDate, settlementId }: {
  organizationId: string;
  workOrderId: string;
  requestId: string;
  actorId: string | null;
  costDate: string;
  settlementId?: string;
}) {
  const id = useId();
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [lastCompletedOperationId, setLastCompletedOperationId] = useState("");
  const [feedback, setFeedback] = useState<Feedback>({ status: "idle" });
  const unconfirmed = feedback.status === "unconfirmed";
  const locked = !actorId || pending || unconfirmed;
  const history = `/app/maintenance/${requestId}/vendor-settlements`;
  const exactReceipt = (id: string) => `${history}?${new URLSearchParams({ receipt: id })}`;
  const sameScope = (operation: Omit<VendorSettlementReceipt, "settlementId">) => operation.expectedActorId === actorId
    && operation.organizationId === organizationId && operation.workOrderId === workOrderId && operation.requestId === requestId;

  useEffect(() => {
    if (unconfirmed && !pending) retryButton.current?.focus();
  }, [pending, unconfirmed]);

  async function send(submission: Submission, retry: boolean) {
    if (inFlight.current || !sameScope(submission)) return;
    inFlight.current = true;
    setPending(true);
    if (!retry) setFeedback({ status: "idle" });
    try {
      const result = await updateVendorSettlement(submission.form);
      if (result.status === "confirmed" && result.receipt && sameScope(result.receipt)
        && result.receipt.operationId === submission.operationId && result.receipt.action === submission.action
        && receiptId.safeParse(result.receipt.settlementId).success
        && (submission.action === "record" || result.receipt.settlementId === submission.settlementId)) {
        setFeedback({ status: "confirmed", receipt: result.receipt });
        setLastCompletedOperationId(submission.operationId);
      } else if (result.status === "rejected" && !retry) {
        setFeedback(result);
      } else {
        setFeedback({ status: "unconfirmed", submission, rejection: result.status === "rejected" ? result.message : undefined });
      }
    } catch {
      setFeedback({ status: "unconfirmed", submission });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !actorId || inFlight.current) return;
    const form = new FormData(event.currentTarget);
    const operationId = crypto.randomUUID();
    form.set("operationId", operationId);
    void send({ form, operationId, organizationId, workOrderId, requestId, expectedActorId: actorId,
      action: settlementId ? "reverse" : "record", settlementId }, false);
  }

  return <div className="space-y-3">
    <form key={[actorId, settlementId ?? "record", lastCompletedOperationId].join(":")} method="post" onSubmit={submit} className="space-y-3" onChange={() => {
      if (feedback.status === "confirmed" || feedback.status === "rejected") setFeedback({ status: "idle" });
    }}>
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="expectedActorId" value={actorId ?? ""} />
      <input type="hidden" name="action" value={settlementId ? "reverse" : "record"} />
      <fieldset className="space-y-3" disabled={locked}>
        {settlementId ? <>
          <input name="settlementId" type="hidden" value={settlementId} />
          <div className="space-y-2">
            <Label htmlFor={id + "-reason"}>Correction reason</Label>
            <Input id={id + "-reason"} name="reason" minLength={8} maxLength={300} required />
          </div>
        </> : <>
          <p className="text-sm text-muted-foreground">Use this form after paying the full posted amount outside Crecy.</p>
          <div className="space-y-2">
            <Label htmlFor={id + "-date"}>Date paid</Label>
            <Input id={id + "-date"} name="settledOn" type="date" min={costDate} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id + "-method"}>Payment method</Label>
            <NativeSelect id={id + "-method"} name="method" defaultValue="bank_transfer">
              <option value="bank_transfer">Bank transfer</option><option value="check">Check</option><option value="cash">Cash</option>
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor={id + "-reference"}>Bank or receipt reference</Label>
            <Input id={id + "-reference"} name="reference" minLength={3} maxLength={120} required />
          </div>
        </>}
        <Button type="submit" variant={settlementId ? "outline" : "default"}>
          {pending ? "Saving…" : settlementId ? "Record correction" : "Record external payment"}
        </Button>
      </fieldset>
    </form>
    {feedback.status === "confirmed" && sameScope(feedback.receipt) ? <p role="status" className="text-sm">
      {feedback.receipt.action === "reverse" ? "Settlement correction recorded." : "External vendor settlement recorded."}{" "}
      <Link className="underline" href={exactReceipt(feedback.receipt.settlementId)}>View vendor payment receipt</Link>
    </p> : null}
    {feedback.status === "rejected" ? <p role="alert" className="text-sm">{feedback.message}</p> : null}
    {feedback.status === "unconfirmed" ? <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p role="alert">The vendor settlement outcome could not be confirmed.</p>
      {sameScope(feedback.submission) ? <>
        {feedback.rejection ? <p>The latest retry was rejected. {feedback.rejection}</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button ref={retryButton} type="button" size="sm" variant="outline" disabled={pending}
            onClick={() => void send(feedback.submission, true)}>Retry same vendor settlement</Button>
          <a className="underline" href={feedback.submission.settlementId ? exactReceipt(feedback.submission.settlementId) : history}
            target="_blank" rel="noreferrer">Check vendor payment records (opens in a new tab)</a>
        </div>
      </> : <p>Reopen the original work order with the same account and workspace to recover this settlement.</p>}
    </div> : null}
  </div>;
}
