"use client";

import { useActionState, useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import { createOrganizationAction } from "@/app/onboarding/organization/actions";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { InfoHint } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { initialActionState, type ActionState } from "@/lib/actions/state";
import type { PriceBook } from "@/lib/marketing/pricing";
import { operatingGeography } from "@/lib/organization/operating-geography";
import type { organizationDraftSchema } from "@/lib/validation/onboarding";
import type { z } from "zod";

function suggestIdentifier(name: string) {
  return name.normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").slice(0, 72).replace(/^-|-$/g, "");
}

export type ConsentDocumentSummary = {
  code: string;
  title: string;
  version: string;
  effectiveDate: string;
  route: string;
  state: string;
};

export function OrganizationForm({
  consentDocuments,
  consentVersion,
  consentBlockedReason,
  initialCustomerPath = "property_manager",
  initialCountry = "US",
  signupIntentId,
  idempotencyKey,
  savedDraft,
}: {
  consentDocuments: ConsentDocumentSummary[];
  consentVersion: string | null;
  consentBlockedReason: string | null;
  initialCustomerPath?: "self_managing" | "property_manager";
  initialCountry?: PriceBook;
  signupIntentId?: string;
  idempotencyKey: string;
  savedDraft?: { revision: number; fields: z.infer<typeof organizationDraftSchema> };
}) {
  const [state, action, pending] = useActionState<ActionState & { revision?: number }, FormData>(createOrganizationAction, initialActionState);
  const [name, setName] = useState(savedDraft?.fields.displayName ?? "");
  const [editedIdentifier, setEditedIdentifier] = useState<string | null>(savedDraft?.fields.slug || null);
  const [path, setPath] = useState(savedDraft?.fields.customerPath ?? initialCustomerPath);
  const restoredCountry = savedDraft?.fields.headquartersCountryCode ?? initialCountry;
  const [country, setCountry] = useState(restoredCountry);
  const [locale, setLocale] = useState<string>(savedDraft?.fields.defaultLocale ?? operatingGeography[restoredCountry].locale);
  const [timeZone, setTimeZone] = useState<string>(savedDraft?.fields.defaultTimeZone ?? operatingGeography[restoredCountry].timeZones[0]);
  const acceptance = useRef<HTMLInputElement>(null);
  const timeZones = Array.from(new Set([...operatingGeography[country].timeZones, timeZone]));
  const draftDocuments = consentDocuments.filter((document) => document.state !== "published");
  const suggestedIdentifier = name.trim() ? `${suggestIdentifier(name) || "workspace"}-${idempotencyKey.slice(0, 8)}` : "";
  return (
    <form action={action} onReset={(event) => {
      event.preventDefault();
      if (acceptance.current) acceptance.current.checked = false;
    }} className="space-y-6" noValidate>
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {savedDraft ? (
        <>
          <input type="hidden" name="startPath" value={initialCustomerPath} />
          <input type="hidden" name="setupRevision" value={state.revision ?? savedDraft.revision} />
        </>
      ) : null}
      {signupIntentId ? <input type="hidden" name="signupIntentId" value={signupIntentId} /> : null}
      {consentVersion ? <input type="hidden" name="consentVersion" value={consentVersion} /> : null}
      {consentBlockedReason ? (
        <Alert variant="destructive" data-testid="consent-blocked">
          <AlertCircle aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Workspace creation is unavailable</AlertTitle>
          <AlertDescription>
            Crecy&rsquo;s binding legal documents are not published on this deployment, so no workspace can be
            created here. This is a configuration gate, not a problem with your details.
          </AlertDescription>
        </Alert>
      ) : null}
      {state.status === "error" ? <Alert variant="destructive"><AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>Workspace not created</AlertTitle><AlertDescription>{state.message}{state.requestId ? ` Request ${state.requestId}.` : ""}</AlertDescription></Alert> : null}
      {state.status === "success" ? <p role="status" className="text-sm text-muted-foreground">{state.message}</p> : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2"><div className="flex items-center gap-1.5"><Label htmlFor="displayName">Workspace name</Label><InfoHint label="The name residents, owners, and staff see across Crecy." /></div>
          <Input id="displayName" name="displayName" className="mt-2" placeholder={path === "self_managing" ? "My rentals" : "Northstar Property Group"} required value={name}
            onChange={(event) => setName(event.target.value)} aria-invalid={Boolean(state.fieldErrors?.displayName)}
            aria-describedby={state.fieldErrors?.displayName ? "workspace-name-error" : undefined} />
          <FieldError id="workspace-name-error" messages={state.fieldErrors?.displayName} />
        </div>
        <div className="sm:col-span-2"><Label htmlFor="slug">Workspace identifier</Label>
          <Input id="slug" name="slug" className="mt-2" placeholder="northstar" required
            value={editedIdentifier ?? suggestedIdentifier} onChange={(event) => setEditedIdentifier(event.target.value)}
            aria-invalid={Boolean(state.fieldErrors?.slug)} aria-describedby={state.fieldErrors?.slug ? "workspace-slug-error" : undefined} />
          <FieldError id="workspace-slug-error" messages={state.fieldErrors?.slug} />
        </div>
        <div>
          <Label htmlFor="customerPath">How you operate</Label>
          <NativeSelect id="customerPath" name="customerPath" className="mt-2" value={path} onChange={(event) => {
            const value = event.target.value;
            if (value === "self_managing" || value === "property_manager") setPath(value);
          }}><option value="property_manager">Property manager</option><option value="self_managing">Self-managing owner</option></NativeSelect>
          <FieldError messages={state.fieldErrors?.customerPath} />
        </div>
        <div>
          <div className="flex items-center gap-1.5"><Label htmlFor="headquartersCountryCode">{path === "self_managing" ? "Country" : "Headquarters country"}</Label>
            <InfoHint label="Sets the workspace’s starting billing country and suggests a language and time zone." /></div>
          <NativeSelect id="headquartersCountryCode" name="headquartersCountryCode" className="mt-2" value={country} onChange={(event) => {
            const value = event.target.value;
            if (value !== "US" && value !== "CA" && value !== "MX") return;
            setCountry(value);
            setLocale((current) => current === operatingGeography[country].locale ? operatingGeography[value].locale : current);
            setTimeZone(operatingGeography[value].timeZones[0]);
          }}><option value="US">United States</option><option value="CA">Canada</option><option value="MX">Mexico</option></NativeSelect>
          <FieldError messages={state.fieldErrors?.headquartersCountryCode} />
          {initialCountry !== country && signupIntentId ? <p className="mt-2 text-sm text-muted-foreground">Your selected price book was {initialCountry}. Confirm the billing country when you choose a subscription.</p> : null}
        </div>
        <div>
          <Label htmlFor="defaultLocale">Workspace locale</Label>
          <NativeSelect id="defaultLocale" name="defaultLocale" className="mt-2" value={locale}
            onChange={(event) => setLocale(event.target.value)} aria-invalid={Boolean(state.fieldErrors?.defaultLocale)}
            aria-describedby={state.fieldErrors?.defaultLocale ? "workspace-locale-hint workspace-locale-error" : "workspace-locale-hint"}>
            <option value="en-US" lang="en-US">English (United States)</option>
            <option value="es-MX" lang="es-MX">Español (México)</option>
            <option value="en-CA" lang="en-CA">English (Canada)</option>
            <option value="fr-CA" lang="fr-CA">Français (Canada)</option>
          </NativeSelect>
          <p id="workspace-locale-hint" className="mt-1.5 text-xs text-muted-foreground">Used by some workspace notifications. Setup and account recovery are available in English.</p>
          <FieldError id="workspace-locale-error" messages={state.fieldErrors?.defaultLocale} />
        </div>
        <div>
          <Label htmlFor="defaultTimeZone">Time zone</Label>
          <NativeSelect id="defaultTimeZone" name="defaultTimeZone" className="mt-2" value={timeZone} onChange={(event) => setTimeZone(event.target.value)}
            aria-invalid={Boolean(state.fieldErrors?.defaultTimeZone)} aria-describedby={state.fieldErrors?.defaultTimeZone ? "workspace-timezone-error" : undefined}>
            {timeZones.map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
          </NativeSelect>
          <FieldError id="workspace-timezone-error" messages={state.fieldErrors?.defaultTimeZone} />
        </div>
      </div>
      {/* The checkbox names the exact artifacts and versions being accepted, and links to each one.
          It previously said "the Terms" and "the Privacy Notice" while linking to nothing at all. */}
      <div className="space-y-3">
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border bg-muted/40 p-4 text-sm leading-5">
          <input ref={acceptance} type="checkbox" name="acceptedTerms" className="mt-1 h-4 w-4 accent-primary" />
          <span data-testid="consent-statement">
            I agree to the{" "}
            {consentDocuments.map((document, index) => (
              <span key={document.code}>
                {index > 0 ? (index === consentDocuments.length - 1 ? " and " : ", ") : null}
                <a href={document.route} target="_blank" rel="noreferrer" className="font-medium underline" data-testid={`consent-link-${document.code}`}>
                  {document.title}
                </a>{" "}
                <span className="text-muted-foreground">(v{document.version}, effective {document.effectiveDate})</span>
              </span>
            ))}
            {consentDocuments.length ? " for this workspace." : "Crecy legal documents. No documents are available on this deployment."}
          </span>
        </label>
        {draftDocuments.length ? (
          <p className="text-xs text-warning-foreground" data-testid="consent-draft-warning">
            {draftDocuments.map((document) => document.title).join(" and ")}{" "}
            {draftDocuments.length === 1 ? "is" : "are"} still a draft pending legal review. Consent recorded
            here is bound to that draft version and is not a production acceptance.
          </p>
        ) : null}
        <FieldError messages={state.fieldErrors?.acceptedTerms} />
      </div>
      <div className="flex flex-wrap justify-end gap-3">
        <SubmitButton>Create Crecy workspace</SubmitButton>
        {savedDraft ? <Button type="submit" name="saveDraft" value="yes" disabled={pending} variant="outline">Save workspace draft</Button> : null}
      </div>
    </form>
  );
}
