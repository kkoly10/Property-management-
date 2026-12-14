"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { ownerReviewActorHeader } from "./review-actor-header";

const unknownResult = "The result could not be confirmed. Retry the same request.";

export function useOwnerWriteReview(organizationId: string | null, actorId: string | null, record: string, disabled: boolean) {
  const router = useRouter();
  const currentScope = organizationId && actorId ? JSON.stringify([organizationId, actorId, record]) : null;
  const latestScope = useRef(currentScope);
  const operation = useRef<{ key: string; body: string } | null>(null);
  const inFlight = useRef(false);
  const [draftScope, setDraftScope] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scopeChanged = draftScope !== null && draftScope !== currentScope;
  const locked = disabled || !currentScope || scopeChanged || pending;
  useEffect(() => {
    latestScope.current = currentScope;
    return () => { latestScope.current = null; };
  }, [currentScope]);

  function edit() {
    if (locked || unconfirmed || inFlight.current) return false;
    setDraftScope(currentScope);
    operation.current = null;
    setError(null);
    return true;
  }

  async function submit<Receipt>(path: "/api/v1/owners" | "/api/v1/ownership-interests", fields: object,
    receipt: z.ZodType<Receipt>, rejected: string) {
    if (locked || inFlight.current || !actorId) return null;
    inFlight.current = true;
    setPending(true);
    setError(null);
    setDraftScope(currentScope);
    operation.current ??= { key: crypto.randomUUID(), body: JSON.stringify({ organizationId, ...fields }) };
    const original = operation.current;
    try {
      const response = await fetch(path, { method: "POST", headers: {
        "content-type": "application/json", "idempotency-key": original.key, [ownerReviewActorHeader]: actorId,
      }, body: original.body });
      const data = await response.json().catch(() => null);
      if (!response.ok && response.status < 500) {
        setError(typeof data?.error === "string" ? data.error : rejected);
        return null;
      }
      const confirmed = receipt.safeParse(data);
      if (response.status === 201 && confirmed.success) {
        operation.current = null;
        setUnconfirmed(false);
        if (latestScope.current === currentScope) router.refresh();
        return confirmed.data;
      }
      setUnconfirmed(true);
      setError(unknownResult);
    } catch {
      setUnconfirmed(true);
      setError(unknownResult);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
    return null;
  }

  return { scopeChanged, locked, pending, unconfirmed, error, setError, edit, submit };
}
