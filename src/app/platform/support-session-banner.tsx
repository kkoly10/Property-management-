"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LifeBuoy, LoaderCircle, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SupportSessionRow } from "@/lib/data/platform-support";
import {
  endSupportSessionReceipt, supportExpectedActorHeader, supportRejectionHeader, type EndSupportSessionInput,
} from "@/lib/validation/platform-support";

// Persistent, prominent banner shown whenever the platform actor holds an active support session,
// naming the target org + expiry and offering an explicit End. This is audited support access — the
// support actor reads sanitized diagnostics only and can mutate no tenant data.
export function SupportSessionBanner({ actorId, sessions }: { actorId: string | null; sessions: SupportSessionRow[] }) {
  if (!sessions.length) return null;

  return (
    <div className="sticky top-0 z-50 border-b border-amber-300 bg-amber-50 text-amber-950">
      {sessions.map((session) => <SessionBannerRow key={`${actorId}:${session.organizationId}:${session.supportSessionId}`} actorId={actorId} session={session} />)}
    </div>
  );
}

function SessionBannerRow({ actorId, session }: { actorId: string | null; session: SupportSessionRow }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<EndSupportSessionInput | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  async function end() {
    if (!actorId || pending || confirmed) return;
    setPending(true);
    setError(null);
    const input: EndSupportSessionInput = unconfirmed ?? {
      organizationId: session.organizationId, disposition: "ended", idempotencyKey: crypto.randomUUID(),
    };
    try {
      const response = await fetch(`/api/v1/platform/support-sessions/${session.supportSessionId}/end`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": input.idempotencyKey, [supportExpectedActorHeader]: actorId },
        body: JSON.stringify(input),
      });
      const body = await response.json();
      if (!unconfirmed && !response.ok && response.headers.get(supportRejectionHeader) === "1" && typeof body?.error === "string") {
        setError(body.error);
        return;
      }
      const receipt = endSupportSessionReceipt.safeParse(body);
      if (response.status !== 200 || response.headers.get("idempotency-key") !== input.idempotencyKey || !receipt.success ||
          receipt.data.supportSessionId !== session.supportSessionId || receipt.data.organizationId !== input.organizationId ||
          receipt.data.status !== input.disposition) {
        setUnconfirmed(input);
        return;
      }
      setUnconfirmed(null);
      setConfirmed(true);
      router.refresh();
    } catch {
      setUnconfirmed(input);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="flex items-center gap-2 text-sm font-medium">
        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          Support session {unconfirmed ? "closure unconfirmed" : "active"} for <span className="font-semibold">{session.organizationName ?? session.organizationId}</span>
          {session.expiresAt ? <> · expires {new Date(session.expiresAt).toLocaleString()}</> : null} · read-only audited access
        </span>
      </p>
      <div className="flex items-center gap-3">
        {error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}
        {unconfirmed ? <span role="status" className="text-xs">Retry to confirm the same closure.</span> : null}
        {!actorId ? <span role="status" className="text-xs">Refresh to verify your support account.</span> : null}
        <Button size="sm" variant="outline" disabled={!actorId || pending || confirmed} onClick={end}>
          {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <LifeBuoy className="h-4 w-4" />}
          {unconfirmed ? "Retry ending session" : "End session"}
        </Button>
      </div>
    </div>
  );
}
