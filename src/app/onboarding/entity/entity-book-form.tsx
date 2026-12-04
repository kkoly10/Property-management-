"use client";

import { useActionState, useState } from "react";
import { AlertCircle } from "lucide-react";
import { createEntityBookAction } from "@/app/onboarding/entity/actions";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { initialActionState } from "@/lib/actions/state";
import { operatingGeography } from "@/lib/organization/operating-geography";
import type { EntityBookDraft, EntitySetupActionState } from "./setup-state";

export function EntityBookForm({
  organizationId,
  country = "US",
  draft,
  idempotencyKey,
}: {
  organizationId?: string;
  country?: "US" | "CA" | "MX";
  draft?: { revision: number; fields: EntityBookDraft };
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState<EntitySetupActionState, FormData>(createEntityBookAction, initialActionState);
  const [legalName, setLegalName] = useState(draft?.fields.legalName ?? "");
  const [displayName, setDisplayName] = useState(draft?.fields.displayName ?? "");
  const [bookName, setBookName] = useState(draft?.fields.bookName ?? "");
  const [entityType, setEntityType] = useState<string>(draft?.fields.entityType ?? "company");
  const [bookCountry, setBookCountry] = useState(draft?.fields.countryCode ?? country);
  return (
    <form action={action} onReset={(event) => event.preventDefault()} className="space-y-6" noValidate>
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <input type="hidden" name="revision" value={state.revision ?? draft?.revision ?? 0} />
      {state.status === "error" ? <Alert variant="destructive"><AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>Entity and book not created</AlertTitle><AlertDescription>{state.message}{state.requestId ? ` Request ${state.requestId}.` : ""}</AlertDescription></Alert> : null}
      {state.status === "success" ? <p role="status" className="text-sm text-muted-foreground">{state.message}</p> : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2"><Label htmlFor="legalName">Legal name</Label><Input id="legalName" name="legalName" className="mt-2" placeholder="Northstar Property Management LLC" required value={legalName} onChange={(event) => setLegalName(event.target.value)} /><FieldError messages={state.fieldErrors?.legalName} /></div>
        <div><Label htmlFor="displayName">Display name</Label><Input id="displayName" name="displayName" className="mt-2" placeholder="Northstar PM" required value={displayName} onChange={(event) => setDisplayName(event.target.value)} /><FieldError messages={state.fieldErrors?.displayName} /></div>
        <div><Label htmlFor="entityType">Entity type</Label><NativeSelect id="entityType" name="entityType" className="mt-2" value={entityType} onChange={(event) => setEntityType(event.target.value)}><option value="company">Company</option><option value="individual">Individual</option><option value="sole_proprietor">Sole proprietor</option><option value="partnership">Partnership</option><option value="trust">Trust</option><option value="other">Other</option></NativeSelect><FieldError messages={state.fieldErrors?.entityType} /></div>
        <div><Label htmlFor="countryCode">Country</Label><NativeSelect id="countryCode" name="countryCode" className="mt-2" value={bookCountry} onChange={(event) => {
          const value = event.target.value;
          if (value === "US" || value === "CA" || value === "MX") setBookCountry(value);
        }}><option value="US">United States</option><option value="CA">Canada</option><option value="MX">Mexico</option></NativeSelect><FieldError messages={state.fieldErrors?.countryCode} /></div>
        <div><Label htmlFor="currencyCode">Functional currency</Label><Input id="currencyCode" name="currencyCode" className="mt-2" value={operatingGeography[bookCountry].currency} readOnly /><FieldError messages={state.fieldErrors?.currencyCode} /></div>
        <div className="sm:col-span-2"><Label htmlFor="bookName">Accounting book name</Label><Input id="bookName" name="bookName" className="mt-2" placeholder="Virginia operating book" required value={bookName} onChange={(event) => setBookName(event.target.value)} /><FieldError messages={state.fieldErrors?.bookName} /></div>
      </div>
      <Alert variant="info"><AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>One currency per book</AlertTitle><AlertDescription>Once the first financial transaction posts, the book currency cannot change. Create a separate book for another currency.</AlertDescription></Alert>
      <div className="flex flex-wrap justify-end gap-3">
        {organizationId ? <Button type="submit" name="saveDraft" value="yes" variant="outline" disabled={pending}>Save draft</Button> : null}
        <SubmitButton>Create entity and book</SubmitButton>
      </div>
    </form>
  );
}
