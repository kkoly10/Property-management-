"use client";

import { useActionState, useState } from "react";
import { AlertCircle } from "lucide-react";
import { createPropertyAction } from "@/app/onboarding/property/actions";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState, type ActionState } from "@/lib/actions/state";
import type { AccountingBookOption } from "@/lib/data/portfolio";
import type { PropertySetupDraft } from "@/lib/validation/inventory-setup";

const regions = {
  US: { label: "United States", zones: ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"] },
  CA: { label: "Canada", zones: ["America/Toronto", "America/Winnipeg", "America/Edmonton", "America/Vancouver", "America/Halifax", "America/St_Johns"] },
  MX: { label: "Mexico", zones: ["America/Mexico_City", "America/Cancun", "America/Chihuahua", "America/Mazatlan", "America/Tijuana"] },
} as const;

const addressFields = [
  { name: "addressLine1", label: "Street address", required: true, wide: true },
  { name: "addressLine2", label: "Address line 2 (optional)", required: false, wide: true },
  { name: "locality", label: "City or locality", required: false, wide: false },
  { name: "subdivisionCode", label: "State or province", required: false, wide: false },
  { name: "postalCode", label: "Postal code", required: false, wide: false },
] as const;

export function PropertyForm({
  books, organizationId, draft, operationKey,
}: {
  books: AccountingBookOption[];
  organizationId?: string;
  draft?: { revision: number; fields: PropertySetupDraft };
  operationKey: string;
}) {
  const [state, action, pending] = useActionState<ActionState & { revision?: number }, FormData>(createPropertyAction, initialActionState);
  const [fields, setFields] = useState(draft?.fields ?? {});
  const [bookId, setBookId] = useState(draft?.fields.accountingBookId ?? books[0]?.id ?? "");
  const book = books.find((item) => item.id === bookId);
  const country = book?.countryCode === "CA" || book?.countryCode === "MX" ? book.countryCode : "US";
  const region = regions[country];
  const timeZone = fields.timeZone ?? region.zones[0];

  function changeBook(id: string) {
    setBookId(id);
    const next = books.find((item) => item.id === id);
    if (next?.countryCode !== book?.countryCode) setFields((current) => ({ ...current, timeZone: undefined }));
  }

  return (
    <form action={action} className="space-y-6" noValidate>
      <input type="hidden" name="idempotencyKey" value={operationKey} />
      <input type="hidden" name="revision" value={state.revision ?? draft?.revision ?? 0} />
      <input type="hidden" name="countryCode" value={country} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      {state.status === "error" ? (
        <Alert variant="destructive"><AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>Property setup could not continue</AlertTitle>
          <AlertDescription>{state.message}</AlertDescription></Alert>
      ) : null}
      {state.status === "success" ? <p role="status" className="text-sm text-muted-foreground">{state.message}</p> : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label htmlFor="accountingBookId">Operating entity and accounting book</Label>
          <NativeSelect id="accountingBookId" name="accountingBookId" className="mt-2" required value={book?.id ?? ""} onChange={(event) => changeBook(event.target.value)}>
            <option value="" disabled>Choose a book</option>
            {books.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.currencyCode}</option>)}
          </NativeSelect>
          <FieldError messages={state.fieldErrors?.accountingBookId} />
        </div>
        <div>
          <Label htmlFor="name">Property name</Label>
          <Input id="name" name="name" className="mt-2" placeholder="Maple Court" required value={fields.name ?? ""}
            onChange={(event) => setFields((current) => ({ ...current, name: event.target.value }))}
            aria-invalid={Boolean(state.fieldErrors?.name)} aria-describedby={state.fieldErrors?.name ? "property-name-error" : undefined} />
          <FieldError id="property-name-error" messages={state.fieldErrors?.name} />
        </div>
        <div>
          <Label htmlFor="propertyType">Property type</Label>
          <NativeSelect id="propertyType" name="propertyType" className="mt-2" value={fields.propertyType ?? "multifamily"}
            onChange={(event) => setFields((current) => ({ ...current, propertyType: event.target.value as PropertySetupDraft["propertyType"] }))}>
            <option value="single_family">Single family</option><option value="multifamily">Multifamily</option>
            <option value="mixed_use">Mixed use</option><option value="student_housing">Student housing</option>
            <option value="other_residential">Other residential</option>
          </NativeSelect>
        </div>
        {addressFields.map(({ name, label, required, wide }) => (
          <div key={name} className={wide ? "sm:col-span-2" : undefined}>
            <Label htmlFor={name}>{label}</Label>
            <Input id={name} name={name} className="mt-2" required={required} value={fields[name] ?? ""}
              onChange={(event) => setFields((current) => ({ ...current, [name]: event.target.value }))}
              aria-invalid={Boolean(state.fieldErrors?.[name])} aria-describedby={state.fieldErrors?.[name] ? `property-${name}-error` : undefined} />
            <FieldError id={`property-${name}-error`} messages={state.fieldErrors?.[name]} />
          </div>
        ))}
        <div>
          <Label htmlFor="countryCode">Country</Label>
          <Input id="countryCode" className="mt-2" value={region.label} readOnly />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="timeZone">Time zone</Label>
          <NativeSelect id="timeZone" name="timeZone" className="mt-2" value={timeZone}
            onChange={(event) => setFields((current) => ({ ...current, timeZone: event.target.value }))}>
            {Array.from(new Set([timeZone, ...region.zones])).map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
          </NativeSelect>
          <FieldError messages={state.fieldErrors?.timeZone} />
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-3">
        <SubmitButton>Create property</SubmitButton>
        {draft ? <Button type="submit" name="saveDraft" value="yes" disabled={pending} variant="outline">Save property draft</Button> : null}
      </div>
    </form>
  );
}
