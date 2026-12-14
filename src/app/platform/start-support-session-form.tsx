"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  startSupportSessionReceipt, supportExpectedActorHeader, supportRejectionHeader, type StartSupportSessionInput,
} from "@/lib/validation/platform-support";

// Opens an audited, time-boxed support session against a target org. Requires AAL2 step-up + a
// mandatory reason (8–500 chars). Read-only for the pilot.
export function StartSupportSessionForm({ actorId, organizationId, disabled }: { actorId: string | null; organizationId: string; disabled: boolean }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [ttlMinutes, setTtlMinutes] = useState(60);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const request = useRef<StartSupportSessionInput | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!actorId || disabled || pending || confirmed) return;
    if (reason.trim().length < 8) { setError("Enter a support reason of at least 8 characters."); return; }
    setPending(true);
    setError(null);
    const input = request.current ?? { organizationId, reason: reason.trim(), ttlMinutes, idempotencyKey: crypto.randomUUID() };
    request.current = input;
    try {
      const response = await fetch("/api/v1/platform/support-sessions", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": input.idempotencyKey, [supportExpectedActorHeader]: actorId },
        body: JSON.stringify(input),
      });
      const body = await response.json();
      const refusal = response.headers.get(supportRejectionHeader);
      if (!unconfirmed && !response.ok && (refusal === "1" || refusal === "mfa") && typeof body?.error === "string") {
        request.current = null;
        if (refusal === "mfa") {
          window.location.assign(`/settings/security/mfa?returnTo=${encodeURIComponent(`/platform/${organizationId}`)}`);
          return;
        }
        setError(body.error);
        return;
      }
      const receipt = startSupportSessionReceipt.safeParse(body);
      if (response.status !== 201 || response.headers.get("idempotency-key") !== input.idempotencyKey || !receipt.success ||
          receipt.data.organizationId !== input.organizationId ||
          Date.parse(receipt.data.expiresAt) - Date.parse(receipt.data.startedAt) !== input.ttlMinutes * 60_000) {
        setUnconfirmed(true);
        return;
      }
      setUnconfirmed(false);
      setConfirmed(true);
      router.refresh();
    } catch {
      setUnconfirmed(true);
    } finally {
      setPending(false);
    }
  }

  const locked = disabled || !actorId || pending || confirmed || unconfirmed;
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="support-reason">Support reason (required, audited)</Label>
        <Textarea id="support-reason" required minLength={8} maxLength={500} rows={2} value={reason} disabled={locked}
          placeholder="Investigating a reported issue on ticket #… — describe why this access is needed." onChange={(event) => setReason(event.target.value)} />
      </div>
      <div className="space-y-2 sm:max-w-xs">
        <Label htmlFor="support-ttl">Session length</Label>
        <NativeSelect id="support-ttl" value={ttlMinutes} disabled={locked} onChange={(event) => setTtlMinutes(Number(event.target.value))}>
          <option value={15}>15 minutes</option>
          <option value={30}>30 minutes</option>
          <option value={60}>60 minutes</option>
          <option value={120}>2 hours</option>
          <option value={240}>4 hours (maximum)</option>
        </NativeSelect>
      </div>
      {error ? <Alert variant="destructive"><AlertTitle>Session not opened</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {unconfirmed ? <Alert variant="info"><AlertTitle>Support session opening unconfirmed</AlertTitle><AlertDescription>Retry to confirm the same audited request.</AlertDescription></Alert> : null}
      {!actorId ? <p role="status" className="text-sm text-muted-foreground">Refresh to verify your support account.</p> : null}
      <Button type="submit" disabled={disabled || !actorId || pending || confirmed}>
        {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
        {unconfirmed ? "Retry opening support session" : "Open audited support session"}
      </Button>
      <p className="text-xs text-muted-foreground">Multi-factor step-up is required. The session grants read-only, sanitized diagnostics for this organization and expires automatically.</p>
    </form>
  );
}
