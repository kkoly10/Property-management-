"use client";

import { useState } from "react";
import { z } from "zod";
import { CheckCircle2, LoaderCircle, Plus } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { OwnerProperty } from "@/lib/data/owners";
import { useOwnerWriteReview } from "../use-owner-write-review";

const interestReceipt = z.object({ ownershipInterestId: z.uuid() });

// Percentage in, fraction out: the schema stores a fraction in (0,1], humans think in percent.
function toFraction(percent: string): number | null {
  if (!percent.trim()) return null;
  const value = Number(percent);
  if (!Number.isFinite(value) || value <= 0 || value > 100) return null;
  return Math.round((value / 100) * 1e8) / 1e8;
}

export function AddInterestForm({ organizationId, actorId, ownerEntityId, properties, guidedProperty, disabled }: {
  organizationId: string | null; actorId: string | null; ownerEntityId: string; properties: OwnerProperty[]; guidedProperty?: OwnerProperty; disabled: boolean;
}) {
  const review = useOwnerWriteReview(organizationId, actorId, `${ownerEntityId}/${guidedProperty?.propertyId ?? "detail"}`, disabled);
  const [propertyId, setPropertyId] = useState(properties[0]?.propertyId ?? "");
  const selectedPropertyId = guidedProperty?.propertyId ?? propertyId;
  const propertyOptions = guidedProperty ? [guidedProperty] : properties;
  const [percent, setPercent] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [effectiveTo, setEffectiveTo] = useState("");
  const [added, setAdded] = useState(false);
  const fieldsLocked = review.locked || review.unconfirmed;

  const changed = <T,>(set: (value: T) => void) => (value: T) => {
    if (!review.edit()) return;
    setAdded(false);
    set(value);
  };
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (review.locked || !selectedPropertyId) return;
    const fraction = toFraction(percent);
    if (fraction === null) { review.setError("Enter a share between 0 and 100%."); return; }
    if (!effectiveFrom) { review.setError("Choose an effective-from date."); return; }
    const recorded = await review.submit("/api/v1/ownership-interests", {
      propertyId: selectedPropertyId, ownerEntityId, ownershipFraction: fraction, effectiveFrom, ...(effectiveTo ? { effectiveTo } : {}),
    }, interestReceipt, "The interest could not be added.");
    if (!recorded) return;
    setAdded(true); setPercent(""); setEffectiveTo("");
  }

  if (review.scopeChanged) return <Alert variant="warning"><AlertTitle>Ownership draft unavailable</AlertTitle>
    <AlertDescription>Return to the original account and workspace to continue this draft.</AlertDescription></Alert>;

  if (propertyOptions.length === 0) return <Card><CardHeader><CardTitle>Add a property</CardTitle><CardDescription>Create a property before recording an ownership interest.</CardDescription></CardHeader></Card>;

  return <Card>
    <CardHeader>
      <CardTitle>Record an ownership interest</CardTitle>
      <CardDescription>Statements require 100% combined ownership on each date with posted income or expenses.</CardDescription>
    </CardHeader>
    <CardContent>
      <form onSubmit={submit} className="space-y-4">
        <div><Label htmlFor="interest-property">Property</Label><NativeSelect id="interest-property" value={selectedPropertyId} onChange={(event) => changed(setPropertyId)(event.target.value)} disabled={fieldsLocked || !!guidedProperty} className="mt-2">{propertyOptions.map((property) => <option key={property.propertyId} value={property.propertyId}>{property.propertyName}</option>)}</NativeSelect></div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div><Label htmlFor="interest-share">Share (%)</Label><Input id="interest-share" inputMode="decimal" value={percent} onChange={(event) => changed(setPercent)(event.target.value)} placeholder="50" disabled={fieldsLocked} className="mt-2" /></div>
          <div><Label htmlFor="interest-from">Effective from</Label><Input id="interest-from" type="date" value={effectiveFrom} onChange={(event) => changed(setEffectiveFrom)(event.target.value)} disabled={fieldsLocked} className="mt-2" /></div>
          <div><Label htmlFor="interest-to">Effective to <span className="text-muted-foreground">(optional)</span></Label><Input id="interest-to" type="date" value={effectiveTo} onChange={(event) => changed(setEffectiveTo)(event.target.value)} disabled={fieldsLocked} className="mt-2" /></div>
        </div>
        {review.error ? <Alert variant="destructive"><AlertTitle>{review.unconfirmed ? "Interest result unconfirmed" : "Interest not added"}</AlertTitle><AlertDescription>{review.error}</AlertDescription></Alert> : null}
        {added ? <Alert variant="info"><CheckCircle2 className="h-5 w-5" /><AlertTitle>Interest recorded</AlertTitle><AlertDescription>It now appears in this owner&apos;s holdings.</AlertDescription></Alert> : null}
        <Button type="submit" disabled={review.locked || !percent.trim() || !effectiveFrom}>{review.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Plus aria-hidden="true" className="h-4 w-4" />}{review.pending ? "Adding…" : review.unconfirmed ? "Retry same request" : "Add interest"}</Button>
      </form>
    </CardContent>
  </Card>;
}
