"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { initialActionState } from "@/lib/actions/state";
import { releaseReservationAction } from "@/lib/tenancies/move-in-action";

export function ReservationReleaseForm({ organizationId, tenancyId, version, operationId }: {
  organizationId: string;
  tenancyId: string;
  version: number;
  operationId: string;
}) {
  const [result, action, busy] = useActionState(releaseReservationAction, initialActionState);
  return <form action={action} className="mt-4 grid gap-4">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="tenancyId" value={tenancyId} />
    <input type="hidden" name="operationId" value={operationId} />
    <input type="hidden" name="expectedVersion" value={version} />
    <div className="grid gap-2">
      <Label htmlFor="reservation-release-reference">Cancellation record reference</Label>
      <Input id="reservation-release-reference" name="evidenceReference" maxLength={240} required />
    </div>
    <label className="flex items-start gap-2 text-sm">
      <input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="confirmed" required />
      <span>I have authority to record this cancellation, and the household never received possession.</span>
    </label>
    {result.message ? <p role={result.status === "error" ? "alert" : "status"} className={result.status === "error" ? "text-sm text-destructive" : "text-sm"}>{result.message}</p> : null}
    <Button variant="outline" className="w-fit" type="submit" disabled={busy}>{busy ? "Saving…" : "Release reservation"}</Button>
  </form>;
}
