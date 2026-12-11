"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatBalance } from "@/lib/tenancies/format-balance";
import { closeoutReceipt, closeoutRejection, readCloseoutCommandReceipt, type CloseoutCommand, type TenancyCloseout } from "@/lib/validation/tenancy-closeout";

const stateLabel = {
  open: "Open",
  planned: "Handback planned",
  canceled: "Plan canceled",
  returned: "Possession returned",
} as const;


type CloseoutAttempt = { tenancyId: string; command: CloseoutCommand; body: string };

export function TenancyCloseoutView({ closeout, organizationId, handbackActorId, reservationReleased = false }: {
  closeout: TenancyCloseout;
  organizationId: string;
  handbackActorId: string | null;
  reservationReleased?: boolean;
}) {
  const router = useRouter();
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const [receipt, setReceipt] = useState(closeoutReceipt.parse(closeout));
  const [pending, setPending] = useState<CloseoutAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [planOn, setPlanOn] = useState(closeout.plannedReturnOn ?? closeout.localToday);
  const [returnOn, setReturnOn] = useState(closeout.localToday);
  const [confirmed, setConfirmed] = useState(false);
  const current = closeout.version > receipt.version ? closeout : receipt;
  const canChange = closeout.canManage && current.state !== "returned"
    && closeout.tenancyStatus !== "closed" && closeout.tenancyStatus !== "scheduled";
  const planMinimum = closeout.possessionStart > closeout.localToday ? closeout.possessionStart : closeout.localToday;
  const pendingHandback = pending?.command.action === "record_return" ? pending : null;

  useEffect(() => {
    if (pendingHandback && !busy) retryButton.current?.focus();
  }, [pendingHandback, busy]);

  async function send(attempt: CloseoutAttempt, retry = false) {
    if (inFlight.current) return;
    const { command, tenancyId, body } = attempt;
    const isHandback = command.action === "record_return";
    const uncertain = isHandback ? "The handback could not be confirmed." : "The result could not be confirmed. Retry the same request.";
    inFlight.current = true;
    setBusy(true);
    setPending(attempt);
    setMessage(null);
    try {
      const response = await fetch(`/api/v1/tenancies/${tenancyId}/closeout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      const data = await response.json();
      const result = response.ok ? readCloseoutCommandReceipt(data, tenancyId, command) : null;
      const rejected = response.status >= 400 && response.status < 500 && (!isHandback || closeoutRejection.safeParse(data).success);
      if (result) {
        setReceipt(result);
        setPending(null);
        setMessage({ error: false, text: stateLabel[result.state] + "." });
        router.refresh();
      } else if (rejected) {
        const text = typeof data?.error === "string" ? data.error : "Check the requested closeout action.";
        if (isHandback && retry) {
          setMessage({ error: true, text: `${uncertain} The latest retry was rejected. ${text}` });
        } else {
          setPending(null);
          if ([401, 404, 409].includes(response.status)) setNeedsReload(true);
          setMessage({ error: true, text });
        }
      } else {
        setMessage({ error: true, text: uncertain });
      }
    } catch {
      setMessage({ error: true, text: uncertain });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const commandScope = () => ({ organizationId, expectedVersion: current.version, idempotencyKey: crypto.randomUUID() });
  function begin(command: CloseoutCommand) {
    if (pending || needsReload) return;
    void send({ tenancyId: closeout.tenancyId, command, body: JSON.stringify(command) });
  }
  function plan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    begin({ ...commandScope(), action: "plan", effectiveOn: planOn });
  }
  function recordReturn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirmed && handbackActorId) begin({ ...commandScope(), action: "record_return", effectiveOn: returnOn,
      returnConfirmed: true, expectedActorId: handbackActorId });
  }

  return <div className="max-w-3xl space-y-6">
    <header className="space-y-3">
      <Link className="inline-flex min-h-11 items-center text-sm font-medium text-muted-foreground underline-offset-4 hover:underline"
        href={`/app/properties/${closeout.propertyId}#residents`}>Back to property tenancies</Link>
      <h1 className="text-3xl font-semibold tracking-tight">Tenancy closeout</h1>
      <p className="break-words text-muted-foreground">{closeout.householdName} · {closeout.propertyName} · {closeout.unitCode}</p>
      <Button asChild variant="outline"><Link href={`/app/tenancies/${closeout.tenancyId}/renewal`}>Tenancy renewal</Link></Button>
    </header>

    <Card id="returned-possession">
      <CardHeader className="space-y-2">
        <CardTitle>Possession and lease dates</CardTitle>
        <div><Badge variant={current.state === "returned" ? "success" : "neutral"}>{reservationReleased ? "Reservation released" : stateLabel[current.state]}</Badge></div>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Recorded lease term</dt><dd>{closeout.leaseStart} to {closeout.leaseEnd ?? "open-ended"}</dd></div>
          <div><dt className="text-muted-foreground">Reserved start date</dt><dd>{closeout.possessionStart}</dd></div>
          <div><dt className="text-muted-foreground">Planned handback</dt><dd>{current.plannedReturnOn ?? "—"}</dd></div>
          <div><dt className="text-muted-foreground">Possession returned</dt><dd>{current.returnedOn ?? "—"}</dd></div>
        </dl>
        {closeout.tenancyStatus === "scheduled" && <p className="mt-4 text-sm text-muted-foreground">Closeout becomes available after this tenancy starts.</p>}
        {closeout.tenancyStatus === "closed" && current.state !== "returned" && !reservationReleased
          && <p className="mt-4 text-sm text-muted-foreground">This historical tenancy is closed. Its handback date wasn’t recorded.</p>}
      </CardContent>
    </Card>

    {message && <p role={message.error ? "alert" : "status"} className={message.error ? "text-sm text-destructive" : "text-sm"}>{message.text}</p>}
    {pending && <div className="space-y-2">
      {pendingHandback && !busy ? <p className="text-sm text-muted-foreground">
        Check the recorded handback or retry the same submission. Keep this tab open to retain your submission.
      </p> : null}
      <div className="flex flex-wrap gap-2">
        <Button ref={pendingHandback ? retryButton : undefined} variant="outline" disabled={busy} onClick={() => void send(pending, true)}>
          {busy ? "Saving…" : pendingHandback ? "Retry same handback" : "Retry same request"}
        </Button>
        {pendingHandback && !busy ? <Button asChild variant="ghost">
          <Link href={`/app/tenancies/${pendingHandback.tenancyId}/closeout#returned-possession`} prefetch={false} target="_blank" rel="noreferrer">
            Check recorded handback
          </Link>
        </Button> : null}
      </div>
    </div>}
    {needsReload && <Button variant="outline" onClick={() => window.location.reload()}>Reload tenancy</Button>}

    {canChange && <Card>
      <CardHeader>
        <CardTitle>Plan a handback</CardTitle>
        <CardDescription>Use this date to track the planned handback. Rent and possession continue until you record the actual handback.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={plan}>
          <fieldset className="space-y-3" disabled={busy || !!pending || needsReload}>
            <label htmlFor="planned-handback" className="block text-sm font-medium">Planned handback date</label>
            <Input id="planned-handback" type="date" min={planMinimum} value={planOn} onChange={(event) => setPlanOn(event.target.value)} required />
            <div className="flex flex-wrap gap-2">
              <Button type="submit">{current.state === "planned" ? "Update plan" : "Save plan"}</Button>
              {current.state === "planned" && <Button type="button" variant="outline"
                onClick={() => begin({ ...commandScope(), action: "cancel" })}>Cancel plan</Button>}
            </div>
          </fieldset>
        </form>
      </CardContent>
    </Card>}

    {canChange && <Card>
      <CardHeader>
        <CardTitle>Record returned possession</CardTitle>
        <CardDescription>
          Record this once the household has returned possession. The handback date is the final day of possession.
          Recording it stops future automatic rent charges for this tenancy and preserves the recorded lease term.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!handbackActorId ? <p role="alert" className="text-sm">The signed-in operator could not be verified. Reopen this closeout to record handback.</p> : null}
        <form method="post" onSubmit={recordReturn}>
          <fieldset className="space-y-3" disabled={busy || !!pending || needsReload || !handbackActorId}>
            <label htmlFor="actual-handback" className="block text-sm font-medium">Actual handback date</label>
            <Input id="actual-handback" type="date" min={closeout.possessionStart} max={closeout.localToday} value={returnOn}
              onChange={(event) => setReturnOn(event.target.value)} required />
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)} required />
              I confirm the household has returned possession on the date above.
            </label>
            <Button type="submit" disabled={!confirmed}>Record handback</Button>
          </fieldset>
        </form>
      </CardContent>
    </Card>}

    <Card id="tenancy-accounting">
      <CardHeader>
        <CardTitle>Final accounting review</CardTitle>
        <CardDescription>Review posted activity for this tenancy. Outstanding charges and unsettled payments can still change the balance.</CardDescription>
      </CardHeader>
      <CardContent>
        {closeout.accounting ? <dl className="grid gap-4 text-sm sm:grid-cols-3">
          <div><dt className="text-muted-foreground">Posted receivable balance</dt><dd className="break-words font-medium">
            {formatBalance(closeout.accounting.balanceMinor, closeout.accounting.currency)}
            {closeout.accounting.balanceMinor.startsWith("-") ? " credit"
              : closeout.accounting.balanceMinor === "0" ? "" : " owed"}
          </dd></div>
          <div><dt className="text-muted-foreground">Open charges</dt><dd>{closeout.accounting.openCharges}</dd></div>
          <div><dt className="text-muted-foreground">Pending or disputed payments</dt><dd>{closeout.accounting.unsettledPayments}</dd></div>
        </dl> : <p className="text-sm text-muted-foreground">Financial access is required to see this balance.</p>}
      </CardContent>
    </Card>
  </div>;
}
