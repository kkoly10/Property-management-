"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, Receipt } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";

const currencySchema = z.enum(["USD", "CAD", "MXN"]);
const postedCostSchema = z.object({ workOrderId: z.uuid(), journalTransactionId: z.uuid(),
  amountMinor: z.number().int().positive(), currencyCode: currencySchema });
const approvalSchema = z.object({ workOrderId: z.uuid(), version: z.number().int().positive(),
  approvalStatus: z.enum(["pending", "approved"]), approvalRound: z.number().int().nonnegative(),
  amountMinor: z.number().int().nonnegative().nullable(), currencyCode: currencySchema });
const rejectionSchema = z.object({ error: z.string().min(1), code: z.string().optional() });
const rejectionStatuses = new Set([400, 401, 403, 404, 409, 422]);
type Result = z.infer<typeof postedCostSchema>;
type ApprovalResult = z.infer<typeof approvalSchema>;
type Action = "post" | "request";
type Operation = { action: Action; endpoint: string; key: string; body: string; organizationId: string; actorId: string;
  workOrderId: string; amountMinor: number | null; currencyCode: string; expectedVersion: number };
type Unconfirmed = { operation: Operation; message?: string };
const toMinor = (value: string) => { if (!value.trim()) return null; const number = Number(value); return Number.isFinite(number) && number >= 0 && Number.isSafeInteger(Math.round(number * 100)) ? Math.round(number * 100) : null; };
const fromMinor = (amountMinor: number | null) => amountMinor !== null ? (amountMinor / 100).toFixed(2) : "";

export function RecordCostForm({ workOrderId, organizationId, actorId, version, mode, defaultCurrencyCode, suggestedAmountMinor, disabled }: {
  workOrderId: string; organizationId: string; actorId: string | null; version: number; mode: "estimate" | "cost-approval" | "cost";
  defaultCurrencyCode: string | null; suggestedAmountMinor: number | null; disabled: boolean;
}) {
  const estimateOnly = mode === "estimate";
  const approvalOnly = mode !== "cost";
  const router = useRouter();
  const [amount, setAmount] = useState(fromMinor(suggestedAmountMinor));
  const [currencyCode, setCurrencyCode] = useState(defaultCurrencyCode ?? "USD");
  const [memo, setMemo] = useState("");
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [approvalRequired, setApprovalRequired] = useState(false);
  const [approval, setApproval] = useState<ApprovalResult | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<Unconfirmed | null>(null);
  const inFlight = useRef(false);

  function changed() { setError(null); setApproval(null); }

  async function send(operation: Operation, retry: boolean) {
    if (disabled || !actorId || inFlight.current) return;
    if (operation.actorId !== actorId || operation.organizationId !== organizationId || operation.workOrderId !== workOrderId) {
      setUnconfirmed({ operation, message: "Reopen the original work order with the same account and workspace to review its recorded activity." });
      return;
    }
    inFlight.current = true;
    setPending(operation.action);
    setError(null);
    const markUnconfirmed = (message?: string) => setUnconfirmed({ operation, message });
    try {
      const response = await fetch(operation.endpoint, {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": operation.key }, body: operation.body,
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const rejection = rejectionSchema.safeParse(body);
        if (retry || !rejectionStatuses.has(response.status) || !rejection.success
          || rejection.data.code === "COMMAND_IN_PROGRESS") {
          markUnconfirmed(retry && rejection.success ? rejection.data.error : undefined);
          return;
        }
        if (rejection.data.code === "WORK_ORDER_COST_APPROVAL_REQUIRED") setApprovalRequired(true);
        setError(rejection.data.error);
        return;
      }

      if (operation.action === "post") {
        const receipt = postedCostSchema.safeParse(body);
        if (!receipt.success || receipt.data.workOrderId !== operation.workOrderId
          || receipt.data.amountMinor !== operation.amountMinor || receipt.data.currencyCode !== operation.currencyCode) {
          markUnconfirmed();
          return;
        }
        setResult(receipt.data);
      } else {
        const receipt = approvalSchema.safeParse(body);
        if (!receipt.success || receipt.data.workOrderId !== operation.workOrderId || receipt.data.version < operation.expectedVersion
          || (operation.amountMinor !== null && (receipt.data.amountMinor !== operation.amountMinor
            || receipt.data.currencyCode !== operation.currencyCode))) {
          markUnconfirmed();
          return;
        }
        setApproval(receipt.data);
      }
      setUnconfirmed(null);
      router.refresh();
    } catch {
      markUnconfirmed();
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  async function submit(action: Action) {
    if (disabled || !actorId || pending || unconfirmed || inFlight.current) return;
    const amountMinor = toMinor(amount);
    const allowScopeOnly = action === "request" && mode === "cost-approval";
    if (amount.trim() && amountMinor === null) { setError("Enter a valid amount."); return; }
    if (!allowScopeOnly && (amountMinor === null || amountMinor <= 0)) { setError("Enter an amount greater than zero."); return; }
    if (estimateOnly && memo.trim().length < 3) { setError("Enter a reason for the revised estimate."); return; }
    const operation = action === "post" ? "cost" : estimateOnly ? "estimate-approval" : "cost-approval";
    const endpoint = `/api/v1/work-orders/${workOrderId}/${operation}`;
    const body = JSON.stringify({ organizationId, expectedActorId: actorId, amountMinor: amountMinor ?? undefined, currencyCode,
      memo: memo.trim() || undefined, expectedVersion: version });
    await send({ action, endpoint, key: crypto.randomUUID(), body, organizationId, actorId, workOrderId,
      amountMinor, currencyCode, expectedVersion: version }, false);
  }

  if (result) {
    const formatted = new Intl.NumberFormat("en-US", { style: "currency", currency: result.currencyCode }).format(result.amountMinor / 100);
    return <Alert className="border-[#abefc6] bg-[#ecfdf3] text-success"><CheckCircle2 className="h-5 w-5" /><AlertTitle>Cost posted to the ledger</AlertTitle><AlertDescription>{formatted} recorded as a repairs expense.</AlertDescription></Alert>;
  }

  const busy = disabled || !actorId || pending !== null || unconfirmed !== null;
  return <form onSubmit={(event) => { event.preventDefault(); void submit(approvalOnly ? "request" : "post"); }} className="space-y-5">
    <WorkspacePanel
      title={estimateOnly ? "Revise estimate" : approvalOnly ? "Owner cost approval" : "Record maintenance cost"}
      description={estimateOnly ? "Send the updated estimate to the property owners for review." : approvalOnly
        ? "Request review again if the actual cost or property ownership changed."
        : "Post the cost as a repairs expense and accounts payable. The posting flows onto the owner statement."}
      bodyClassName="space-y-4 p-5 sm:p-6"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2"><Label htmlFor="wo-cost-amount">{estimateOnly ? "New estimate" : "Cost amount"}</Label><Input id="wo-cost-amount" inputMode="decimal" required={estimateOnly || !approvalOnly} placeholder="0.00" value={amount} disabled={busy} onChange={(event) => { setAmount(event.target.value); changed(); }} /></div>
        <div className="space-y-2"><Label htmlFor="wo-cost-currency">Currency</Label><NativeSelect id="wo-cost-currency" value={currencyCode} disabled={busy} onChange={(event) => { setCurrencyCode(event.target.value); changed(); }}><option value="USD">USD</option><option value="CAD">CAD</option><option value="MXN">MXN</option></NativeSelect></div>
      </div>
      <div className="space-y-2"><Label htmlFor="wo-cost-memo">{estimateOnly ? "Reason for revision" : "Memo (optional)"}</Label><Input id="wo-cost-memo" maxLength={240} required={estimateOnly} placeholder={estimateOnly ? "Vendor supplied an updated quote." : "Replaced the trap and gasket."} value={memo} disabled={busy} onChange={(event) => { setMemo(event.target.value); changed(); }} /></div>
      {error ? <Alert variant="destructive"><AlertTitle>Cost update needs attention</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {unconfirmed ? (
        <>
          <Alert variant="warning">
            <AlertTitle>{unconfirmed.operation.action === "post" ? "Ledger posting unconfirmed" : "Approval request unconfirmed"}</AlertTitle>
            <AlertDescription>
              <p>{unconfirmed.operation.action === "post"
                ? "The cost may already appear in the ledger. Retry to recover the original posting."
                : "The owner review request may already exist. Retry to confirm it."}</p>
              {unconfirmed.message ? <p>{unconfirmed.message}</p> : null}
            </AlertDescription>
          </Alert>
          <Button type="button" className="w-full" disabled={disabled || !actorId || pending !== null} onClick={() => void send(unconfirmed.operation, true)}>
            {pending ? "Checking confirmation…" : unconfirmed.operation.action === "post" ? "Retry cost confirmation" : "Retry approval confirmation"}
          </Button>
        </>
      ) : null}
      {!unconfirmed && approval ? (
        <Alert variant={approval.approvalStatus === "pending" ? "info" : "success"}>
          <AlertTitle>{approval.approvalStatus === "pending" ? "Owner review requested" : "Owner approval on file"}</AlertTitle>
          <AlertDescription>{approval.approvalStatus === "pending"
            ? "The owners can review this amount in their portal."
            : "This amount is within the approved limit."}</AlertDescription>
        </Alert>
      ) : null}
      {!unconfirmed && !approvalOnly ? <Button className="w-full" size="lg" disabled={busy || !amount.trim()}>{pending === "post" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Receipt className="h-4 w-4" />}{pending === "post" ? "Posting…" : "Post cost to ledger"}</Button> : null}
      {!unconfirmed && (approvalOnly || approvalRequired) ? (
        <Button type="button" variant={approvalOnly ? "default" : "outline"} className="w-full" disabled={busy} onClick={() => void submit("request")}>
          {pending === "request" ? "Requesting…" : estimateOnly ? "Request estimate approval" : "Request owner approval"}
        </Button>
      ) : null}
    </WorkspacePanel>
  </form>;
}
