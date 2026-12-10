"use client";

import { useActionState, useEffect, useRef, useState } from "react";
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
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { AccountingBookOption } from "@/lib/data/portfolio";
import type { OperatorOrganization } from "@/lib/organization/context";
import { operatingGeography, suggestedPropertyTimeZone } from "@/lib/organization/operating-geography";
import type { PropertySetupDraft } from "@/lib/validation/inventory-setup";
import { PROPERTY_SETUP_COPY } from "./property-setup-copy";

const addressFields = [
  { name: "addressLine1", required: true, wide: true },
  { name: "addressLine2", required: false, wide: true },
  { name: "locality", required: false, wide: false },
  { name: "subdivisionCode", required: false, wide: false },
  { name: "postalCode", required: false, wide: false },
] as const;

function preserveDraftOnReset(form: HTMLFormElement | null) {
  if (!form) return;
  // React resets action forms during commit, when delegated React events are disabled.
  const keepValues = (event: Event) => event.preventDefault();
  form.addEventListener("reset", keepValues);
  return () => form.removeEventListener("reset", keepValues);
}

export function PropertyForm({
  books, organizationId, workspaceGeography, draft, operationKey, locale = "en-US",
}: {
  books: AccountingBookOption[];
  organizationId?: string;
  workspaceGeography?: Pick<OperatorOrganization, "headquartersCountryCode" | "defaultTimeZone">;
  draft?: { revision: number; fields: PropertySetupDraft };
  operationKey: string;
  locale?: AuthEntryLocale;
}) {
  const [state, action, pending] = useActionState<ActionState & { revision?: number }, FormData>(createPropertyAction, initialActionState);
  const [fields, setFields] = useState(draft?.fields ?? {});
  const [bookId, setBookId] = useState(draft?.fields.accountingBookId ?? books[0]?.id ?? "");
  const book = books.find((item) => item.id === bookId);
  const country = book?.countryCode === "CA" || book?.countryCode === "MX" ? book.countryCode : "US";
  const region = operatingGeography[country];
  const timeZone = fields.timeZone ?? suggestedPropertyTimeZone(country, workspaceGeography);
  const copy = PROPERTY_SETUP_COPY[locale];
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "error") feedback.current?.focus();
  }, [state]);

  function changeBook(id: string) {
    setBookId(id);
    const next = books.find((item) => item.id === id);
    if (next?.countryCode !== book?.countryCode) setFields((current) => ({ ...current, timeZone: undefined }));
  }

  return (
    <form ref={preserveDraftOnReset} action={action} className="space-y-6" noValidate>
      <input type="hidden" name="idempotencyKey" value={operationKey} />
      <input type="hidden" name="revision" value={state.revision ?? draft?.revision ?? 0} />
      <input type="hidden" name="countryCode" value={country} />
      <input type="hidden" name="lang" value={locale} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      {state.status === "error" ? (
        <Alert variant="destructive" ref={feedback} tabIndex={-1}><AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.formError}</AlertTitle>
          <AlertDescription>{state.message}</AlertDescription></Alert>
      ) : null}
      {state.status === "success" ? <p role="status" className="text-sm text-muted-foreground">{state.message}</p> : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label htmlFor="accountingBookId">{copy.accountingBook}</Label>
          <NativeSelect id="accountingBookId" name="accountingBookId" className="mt-2" required value={book?.id ?? ""} onChange={(event) => changeBook(event.target.value)}
            aria-invalid={Boolean(state.fieldErrors?.accountingBookId)} aria-describedby={state.fieldErrors?.accountingBookId ? "property-book-error" : undefined}>
            <option value="" disabled>{copy.chooseBook}</option>
            {books.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.currencyCode}</option>)}
          </NativeSelect>
          <FieldError id="property-book-error" messages={state.fieldErrors?.accountingBookId} />
        </div>
        <div>
          <Label htmlFor="name">{copy.name}</Label>
          <Input id="name" name="name" className="mt-2" placeholder={copy.nameExample} required value={fields.name ?? ""}
            onChange={(event) => setFields((current) => ({ ...current, name: event.target.value }))}
            aria-invalid={Boolean(state.fieldErrors?.name)} aria-describedby={state.fieldErrors?.name ? "property-name-error" : undefined} />
          <FieldError id="property-name-error" messages={state.fieldErrors?.name} />
        </div>
        <div>
          <Label htmlFor="propertyType">{copy.type}</Label>
          <NativeSelect id="propertyType" name="propertyType" className="mt-2" value={fields.propertyType ?? "multifamily"}
            onChange={(event) => setFields((current) => ({ ...current, propertyType: event.target.value as PropertySetupDraft["propertyType"] }))}
            aria-invalid={Boolean(state.fieldErrors?.propertyType)} aria-describedby={state.fieldErrors?.propertyType ? "property-type-error" : undefined}>
            {Object.entries(copy.propertyTypes).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </NativeSelect>
          <FieldError id="property-type-error" messages={state.fieldErrors?.propertyType} />
        </div>
        {addressFields.map(({ name, required, wide }) => (
          <div key={name} className={wide ? "sm:col-span-2" : undefined}>
            <Label htmlFor={name}>{copy.address[name]}</Label>
            <Input id={name} name={name} className="mt-2" required={required} value={fields[name] ?? ""}
              onChange={(event) => setFields((current) => ({ ...current, [name]: event.target.value }))}
              aria-invalid={Boolean(state.fieldErrors?.[name])} aria-describedby={state.fieldErrors?.[name] ? `property-${name}-error` : undefined} />
            <FieldError id={`property-${name}-error`} messages={state.fieldErrors?.[name]} />
          </div>
        ))}
        <div>
          <Label htmlFor="countryCode">{copy.country}</Label>
          <Input id="countryCode" className="mt-2" value={copy.countries[country]} readOnly
            aria-invalid={Boolean(state.fieldErrors?.countryCode)} aria-describedby={state.fieldErrors?.countryCode ? "property-country-error" : undefined} />
          <FieldError id="property-country-error" messages={state.fieldErrors?.countryCode} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="timeZone">{copy.timeZone}</Label>
          <NativeSelect id="timeZone" name="timeZone" className="mt-2" value={timeZone}
            onChange={(event) => setFields((current) => ({ ...current, timeZone: event.target.value }))}
            aria-invalid={Boolean(state.fieldErrors?.timeZone)} aria-describedby={state.fieldErrors?.timeZone ? "property-time-zone-error" : undefined}>
            {Array.from(new Set([timeZone, ...region.timeZones])).map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
          </NativeSelect>
          <FieldError id="property-time-zone-error" messages={state.fieldErrors?.timeZone} />
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-3">
        <SubmitButton pendingLabel={copy.pending}>{copy.create}</SubmitButton>
        {draft ? <Button type="submit" name="saveDraft" value="yes" disabled={pending} variant="outline">{copy.save}</Button> : null}
      </div>
    </form>
  );
}
