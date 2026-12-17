"use client";

import { useActionState, useEffect, useRef, useState } from "react";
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
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { operatingGeography } from "@/lib/organization/operating-geography";
import type { EntityBookDraft, EntitySetupActionState } from "./setup-state";
import { ENTITY_SETUP_COPY } from "./entity-setup-copy";

export function EntityBookForm({
  organizationId,
  presentationLocale = "en-US",
  country = "US",
  draft,
  idempotencyKey,
}: {
  organizationId?: string;
  presentationLocale?: AuthEntryLocale;
  country?: "US" | "CA" | "MX";
  draft?: { revision: number; fields: EntityBookDraft };
  idempotencyKey: string;
}) {
  const copy = ENTITY_SETUP_COPY[presentationLocale];
  const [state, action, pending] = useActionState<EntitySetupActionState, FormData>(createEntityBookAction, initialActionState);
  const [legalName, setLegalName] = useState(draft?.fields.legalName ?? "");
  const [displayName, setDisplayName] = useState(draft?.fields.displayName ?? "");
  const [bookName, setBookName] = useState(draft?.fields.bookName ?? "");
  const [entityType, setEntityType] = useState<string>(draft?.fields.entityType ?? "company");
  const [bookCountry, setBookCountry] = useState(draft?.fields.countryCode ?? country);
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "error") feedback.current?.focus();
  }, [state]);
  const errorProps = (field: keyof EntityBookDraft | "currencyCode") => ({
    "aria-invalid": Boolean(state.fieldErrors?.[field]),
    "aria-describedby": state.fieldErrors?.[field] ? `entity-${field}-error` : undefined,
  });
  return (
    <form action={action} onReset={(event) => event.preventDefault()} className="space-y-6" noValidate>
      <input type="hidden" name="lang" value={presentationLocale} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <input type="hidden" name="revision" value={state.revision ?? draft?.revision ?? 0} />
      {state.status === "error" ? <Alert variant="destructive" ref={feedback} tabIndex={-1}>
        <AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.formError}</AlertTitle>
        <AlertDescription>{state.message}{state.requestId ? ` ${copy.request} ${state.requestId}.` : ""}</AlertDescription>
      </Alert> : null}
      {state.status === "success" ? <p role="status" className="text-sm text-muted-foreground">{state.message}</p> : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label htmlFor="legalName">{copy.legalName}</Label>
          <Input id="legalName" name="legalName" className="mt-2" placeholder={copy.legalNameExample} required value={legalName}
            onChange={(event) => setLegalName(event.target.value)} {...errorProps("legalName")} />
          <FieldError id="entity-legalName-error" messages={state.fieldErrors?.legalName} />
        </div>
        <div>
          <Label htmlFor="displayName">{copy.displayName}</Label>
          <Input id="displayName" name="displayName" className="mt-2" placeholder={copy.displayNameExample} required value={displayName}
            onChange={(event) => setDisplayName(event.target.value)} {...errorProps("displayName")} />
          <FieldError id="entity-displayName-error" messages={state.fieldErrors?.displayName} />
        </div>
        <div>
          <Label htmlFor="entityType">{copy.entityType}</Label>
          <NativeSelect id="entityType" name="entityType" className="mt-2" value={entityType}
            onChange={(event) => setEntityType(event.target.value)} {...errorProps("entityType")}>
            {Object.entries(copy.entityTypes).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </NativeSelect>
          <FieldError id="entity-entityType-error" messages={state.fieldErrors?.entityType} />
        </div>
        <div>
          <Label htmlFor="countryCode">{copy.country}</Label>
          <NativeSelect id="countryCode" name="countryCode" className="mt-2" value={bookCountry} onChange={(event) => {
            const value = event.target.value;
            if (value === "US" || value === "CA" || value === "MX") setBookCountry(value);
          }} {...errorProps("countryCode")}>
            {Object.entries(copy.countries).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </NativeSelect>
          <FieldError id="entity-countryCode-error" messages={state.fieldErrors?.countryCode} />
        </div>
        <div>
          <Label htmlFor="currencyCode">{copy.currency}</Label>
          <Input id="currencyCode" name="currencyCode" className="mt-2" value={operatingGeography[bookCountry].currency}
            readOnly {...errorProps("currencyCode")} />
          <FieldError id="entity-currencyCode-error" messages={state.fieldErrors?.currencyCode} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="bookName">{copy.bookName}</Label>
          <Input id="bookName" name="bookName" className="mt-2" placeholder={copy.bookNameExample} required value={bookName}
            onChange={(event) => setBookName(event.target.value)} {...errorProps("bookName")} />
          <FieldError id="entity-bookName-error" messages={state.fieldErrors?.bookName} />
        </div>
      </div>
      <Alert variant="info"><AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.bookRule}</AlertTitle><AlertDescription>{copy.bookRuleDetail}</AlertDescription></Alert>
      <div className="flex flex-wrap justify-end gap-3">
        {organizationId ? <Button type="submit" name="saveDraft" value="yes" variant="outline" disabled={pending}>{copy.save}</Button> : null}
        <SubmitButton pendingLabel={copy.pending}>{copy.create}</SubmitButton>
      </div>
    </form>
  );
}
