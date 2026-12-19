"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BellRing, CheckCircle2, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export type UrgentPageView = {
  pagedNames: string[];
  pagedAtLabel: string;
  onCall: boolean;
  acknowledgedBy: string | null;
  acknowledgedAtLabel: string | null;
  escalatedCount: number | null;
};

function names(list: string[]): string {
  if (list.length === 0) return "nobody";
  if (list.length === 1) return list[0];
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/**
 * The emergency page on this request: who was woken, and whether anyone has answered. "I'm on it"
 * stops the 20-minute escalation to the property's managers.
 */
export function UrgentPagePanel({ requestId, organizationId, page, canAnswer }: {
  requestId: string; organizationId: string; page: UrgentPageView; canAnswer: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef<string | null>(null);

  async function answer() {
    setPending(true); setError(null);
    key.current ??= crypto.randomUUID();
    try {
      const response = await fetch(`/api/v1/maintenance-requests/${requestId}/page`, {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": key.current },
        body: JSON.stringify({ organizationId }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      key.current = null;
      if (!response.ok) throw new Error(body.error ?? "The page could not be answered.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The page could not be answered.");
    } finally {
      setPending(false);
    }
  }

  if (page.acknowledgedBy) {
    return <Alert variant="success">
      <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
      <AlertTitle>{page.acknowledgedBy} is on it</AlertTitle>
      <AlertDescription>The resident reported an emergency. {page.acknowledgedBy} answered the page{page.acknowledgedAtLabel ? ` on ${page.acknowledgedAtLabel}` : ""}.</AlertDescription>
    </Alert>;
  }

  const who = page.pagedNames.length ? `${names(page.pagedNames)}${page.onCall ? " (on call)" : ""} was paged` : "The team was paged";
  return <Alert variant="warning">
    <BellRing aria-hidden="true" className="h-5 w-5" />
    <AlertTitle>Emergency: nobody has answered yet</AlertTitle>
    <AlertDescription className="space-y-3">
      <p>
        {who} on {page.pagedAtLabel}.{" "}
        {page.escalatedCount === null
          ? "If nobody answers and the request is still new after 20 minutes, the property’s managers are paged too."
          : page.escalatedCount > 0
            ? `Nobody answered in time, so ${page.escalatedCount} ${page.escalatedCount === 1 ? "manager was" : "managers were"} paged as backup.`
            : "Nobody answered in time, and there was no one else to page."}
      </p>
      {canAnswer ? <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" onClick={answer} disabled={pending}>
          {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
          I’m on it
        </Button>
        {error ? <span role="status" className="text-sm text-destructive">{error}</span> : null}
      </div> : null}
    </AlertDescription>
  </Alert>;
}
