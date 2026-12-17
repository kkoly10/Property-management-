"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, LoaderCircle, UserPlus } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { ownershipSetupHref } from "@/lib/organization/ownership-setup";
import { ownerEntityTypes } from "@/lib/validation/owners";
import { useOwnerWriteReview } from "./use-owner-write-review";

const ownerReceipt = z.object({ ownerEntityId: z.uuid() });

export function CreateOwnerForm({ organizationId, actorId, disabled, setup }: {
  organizationId: string | null; actorId: string | null; disabled: boolean; setup?: { organizationId: string; propertyId: string; locale: AuthEntryLocale };
}) {
  const review = useOwnerWriteReview(organizationId, actorId, setup?.propertyId ?? "directory", disabled);
  const [displayName, setDisplayName] = useState("");
  const [entityType, setEntityType] = useState<(typeof ownerEntityTypes)[number]>("person");
  const [email, setEmail] = useState("");
  const [phoneE164, setPhoneE164] = useState("");
  const [added, setAdded] = useState<{ name: string; ownerEntityId: string } | null>(null);
  const nextHref = added && setup && setup.organizationId === organizationId
    ? ownershipSetupHref(`/app/owners/${added.ownerEntityId}`, setup, setup.locale) : null;
  const fieldsLocked = review.locked || review.unconfirmed;

  const changed = <T,>(set: (value: T) => void) => (value: T) => {
    if (!review.edit()) return;
    setAdded(null);
    set(value);
  };

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = displayName.trim();
    if (!name) return;
    const created = await review.submit("/api/v1/owners", {
      displayName: name, entityType, ...(email.trim() ? { email: email.trim() } : {}), ...(phoneE164.trim() ? { phoneE164: phoneE164.trim() } : {}),
    }, ownerReceipt, "The owner could not be added.");
    if (!created) return;
    setAdded({ name, ownerEntityId: created.ownerEntityId });
    setDisplayName(""); setEmail(""); setPhoneE164(""); setEntityType("person");
  }

  if (review.scopeChanged) return <Alert variant="warning"><AlertTitle>Owner draft unavailable</AlertTitle>
    <AlertDescription>Return to the original account and workspace to continue this draft.</AlertDescription></Alert>;

  return <Card>
    <CardHeader><CardTitle>Add an owner</CardTitle><CardDescription>Owners are the people or entities that hold a share of a property.</CardDescription></CardHeader>
    <CardContent>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label htmlFor="owner-name">Name</Label><Input id="owner-name" value={displayName} onChange={(event) => changed(setDisplayName)(event.target.value)} placeholder="Rivera Family Trust" maxLength={160} required disabled={fieldsLocked} className="mt-2" /></div>
          <div><Label htmlFor="owner-type">Type</Label><NativeSelect id="owner-type" value={entityType} onChange={(event) => changed(setEntityType)(event.target.value as (typeof ownerEntityTypes)[number])} disabled={fieldsLocked} className="mt-2">{ownerEntityTypes.map((type) => <option key={type} value={type}>{type[0].toUpperCase() + type.slice(1)}</option>)}</NativeSelect></div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label htmlFor="owner-email">Email <span className="text-muted-foreground">(optional)</span></Label><Input id="owner-email" type="email" value={email} onChange={(event) => changed(setEmail)(event.target.value)} placeholder="owner@example.com" disabled={fieldsLocked} className="mt-2" /></div>
          <div><Label htmlFor="owner-phone">Phone <span className="text-muted-foreground">(optional)</span></Label><Input id="owner-phone" aria-describedby="owner-phone-format" value={phoneE164} onChange={(event) => changed(setPhoneE164)(event.target.value)} placeholder="+14045551234" disabled={fieldsLocked} className="mt-2" /><p id="owner-phone-format" className="mt-1.5 text-xs text-muted-foreground">E.164 format, e.g. +14045551234.</p></div>
        </div>
        {review.error ? <Alert variant="destructive"><AlertTitle>{review.unconfirmed ? "Owner result unconfirmed" : "Owner not added"}</AlertTitle><AlertDescription>{review.error}</AlertDescription></Alert> : null}
        {added ? <Alert variant="info"><CheckCircle2 className="h-5 w-5" /><AlertTitle>{added.name} added</AlertTitle><AlertDescription>
          {nextHref ? <Link href={nextHref} className="font-semibold underline">Record this owner’s property share</Link>
            : "Open the owner to record which properties they hold."}</AlertDescription></Alert> : null}
        <Button type="submit" disabled={review.locked || !displayName.trim()}>{review.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <UserPlus aria-hidden="true" className="h-4 w-4" />}{review.pending ? "Adding…" : review.unconfirmed ? "Retry same request" : "Add owner"}</Button>
      </form>
    </CardContent>
  </Card>;
}
