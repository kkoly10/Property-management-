"use client";

import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle } from "lucide-react";
import { createOrganizationAction, type OrganizationSetupState } from "@/app/onboarding/organization/actions";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { InfoHint } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { initialActionState } from "@/lib/actions/state";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { AUTH_SIGNUP_COPY } from "@/lib/auth/signup-copy";
import { PRICE_BOOKS, type PriceBook } from "@/lib/marketing/pricing";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { operatingGeography } from "@/lib/organization/operating-geography";
import type { organizationDraftSchema } from "@/lib/validation/onboarding";
import type { z } from "zod";
import type { OrganizationConsentReview } from "./consent-review";

function suggestIdentifier(name: string) {
  return name.normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").slice(0, 72).replace(/^-|-$/g, "");
}

export function OrganizationForm({
  presentationLocale = "en-US",
  consentReview,
  consentBlockedReason,
  initialCustomerPath = "property_manager",
  initialCountry = "US",
  signupIntentId,
  idempotencyKey,
  savedDraft,
}: {
  presentationLocale?: AuthEntryLocale;
  consentReview: OrganizationConsentReview | null;
  consentBlockedReason: string | null;
  initialCustomerPath?: "self_managing" | "property_manager";
  initialCountry?: PriceBook;
  signupIntentId?: string;
  idempotencyKey: string;
  savedDraft?: { revision: number; fields: z.infer<typeof organizationDraftSchema> };
}) {
  const copy = WORKSPACE_SETUP_COPY[presentationLocale];
  const priceBookLabel = AUTH_SIGNUP_COPY[presentationLocale].priceBook;
  const [state, action, pending] = useActionState<OrganizationSetupState, FormData>(createOrganizationAction, initialActionState);
  const [name, setName] = useState(savedDraft?.fields.displayName ?? "");
  const [editedIdentifier, setEditedIdentifier] = useState<string | null>(savedDraft?.fields.slug || null);
  const [path, setPath] = useState(savedDraft?.fields.customerPath ?? initialCustomerPath);
  const restoredCountry = savedDraft?.fields.headquartersCountryCode ?? initialCountry;
  const [country, setCountry] = useState(restoredCountry);
  const [locale, setLocale] = useState<string>(savedDraft?.fields.defaultLocale ?? operatingGeography[restoredCountry].locale);
  const [timeZone, setTimeZone] = useState<string>(savedDraft?.fields.defaultTimeZone ?? operatingGeography[restoredCountry].timeZones[0]);
  const [latestReview, setLatestReview] = useState<OrganizationConsentReview>();
  const [reviewedConsent, setReviewedConsent] = useState<OrganizationConsentReview>();
  const [acceptedVersion, setAcceptedVersion] = useState<string | null>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const reviewFeedback = useRef<HTMLDivElement>(null);
  const reviewInstructions = useRef<HTMLParagraphElement>(null);
  // Keep the latest review from the server visible across subsequent independent draft saves.
  if (state.consentReview && state.consentReview !== latestReview) setLatestReview(state.consentReview);
  const consent = reviewedConsent ?? consentReview;
  const awaitingReview = latestReview && latestReview.version !== consent?.version ? latestReview : undefined;
  const consentDocuments = consent?.documents ?? [];
  const acceptedTerms = Boolean(consent && acceptedVersion === consent.version && !awaitingReview);
  const preserveWorkspaceDraftOnReset = useCallback((form: HTMLFormElement | null) => {
    if (!form) return;
    // Action forms reset during React's commit. Keep the draft fields and clear only consent.
    const resetConsent = (event: Event) => {
      event.preventDefault();
      setAcceptedVersion(null);
    };
    form.addEventListener("reset", resetConsent);
    return () => form.removeEventListener("reset", resetConsent);
  }, []);
  const timeZones = Array.from(new Set([...operatingGeography[country].timeZones, timeZone]));
  const draftDocuments = consentDocuments.filter((document) => document.state !== "published");
  const suggestedIdentifier = name.trim() ? `${suggestIdentifier(name) || "workspace"}-${idempotencyKey.slice(0, 8)}` : "";
  useEffect(() => {
    if (state.status === "error") feedback.current?.focus();
    if (state.status === "consent_changed") reviewFeedback.current?.focus();
  }, [state]);
  useEffect(() => {
    if (reviewedConsent) reviewInstructions.current?.focus();
  }, [reviewedConsent]);
  return (
    <form ref={preserveWorkspaceDraftOnReset} action={action} className="space-y-6" noValidate>
      <input type="hidden" name="lang" value={presentationLocale} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {savedDraft ? (
        <>
          <input type="hidden" name="startPath" value={initialCustomerPath} />
          <input type="hidden" name="setupRevision" value={state.revision ?? savedDraft.revision} />
        </>
      ) : null}
      {signupIntentId ? <input type="hidden" name="signupIntentId" value={signupIntentId} /> : null}
      {consent ? <input type="hidden" name="consentVersion" value={consent.version} /> : null}
      {consentBlockedReason ? (
        <Alert variant="destructive" data-testid="consent-blocked">
          <AlertCircle aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.blockedTitle}</AlertTitle>
          <AlertDescription>{copy.blockedBody}</AlertDescription>
        </Alert>
      ) : null}
      {awaitingReview ? (
        <Alert variant="warning" ref={reviewFeedback} tabIndex={-1}>
          <AlertCircle aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.formErrorTitle}</AlertTitle>
          <AlertDescription id="workspace-consent-changed">{copy.legalChanged}</AlertDescription>
          <Button type="button" variant="outline" disabled={pending} aria-describedby="workspace-consent-changed"
            className="col-start-2 mt-3 w-fit whitespace-normal" onClick={() => {
              setAcceptedVersion(null);
              setReviewedConsent(awaitingReview);
            }}>
            {copy.legalReview}
          </Button>
        </Alert>
      ) : null}
      {state.status === "error" ? <Alert variant="destructive" ref={feedback} tabIndex={-1}><AlertCircle aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.formErrorTitle}</AlertTitle><AlertDescription>{state.message}{state.requestId ? ` ${copy.request} ${state.requestId}.` : ""}</AlertDescription></Alert> : null}
      {state.status === "success" ? <p role="status" className="text-sm text-muted-foreground">{state.message}</p> : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2"><div className="flex items-center gap-1.5"><Label htmlFor="displayName">{copy.displayName}</Label><InfoHint label={copy.displayNameHelp} /></div>
          <Input id="displayName" name="displayName" className="mt-2" placeholder={path === "self_managing" ? copy.rentalExample : copy.managementExample} required value={name}
            onChange={(event) => setName(event.target.value)} aria-invalid={Boolean(state.fieldErrors?.displayName)}
            aria-describedby={state.fieldErrors?.displayName ? "workspace-name-error" : undefined} />
          <FieldError id="workspace-name-error" messages={state.fieldErrors?.displayName} />
        </div>
        <div className="sm:col-span-2"><Label htmlFor="slug">{copy.slug}</Label>
          <Input id="slug" name="slug" className="mt-2" placeholder="northstar" required
            value={editedIdentifier ?? suggestedIdentifier} onChange={(event) => setEditedIdentifier(event.target.value)}
            aria-invalid={Boolean(state.fieldErrors?.slug)} aria-describedby={state.fieldErrors?.slug ? "workspace-slug-error" : undefined} />
          <FieldError id="workspace-slug-error" messages={state.fieldErrors?.slug} />
        </div>
        <div>
          <Label htmlFor="customerPath">{copy.customerPath}</Label>
          <NativeSelect id="customerPath" name="customerPath" className="mt-2" value={path} onChange={(event) => {
            const value = event.target.value;
            if (value === "self_managing" || value === "property_manager") setPath(value);
          }} aria-invalid={Boolean(state.fieldErrors?.customerPath)} aria-describedby={state.fieldErrors?.customerPath ? "workspace-path-error" : undefined}>
            <option value="property_manager">{copy.propertyManager}</option><option value="self_managing">{copy.selfManaging}</option>
          </NativeSelect>
          <FieldError id="workspace-path-error" messages={state.fieldErrors?.customerPath} />
        </div>
        <div>
          <div className="flex items-center gap-1.5"><Label htmlFor="headquartersCountryCode">{path === "self_managing" ? copy.country : copy.headquartersCountry}</Label>
            <InfoHint label={copy.countryHelp} /></div>
          <NativeSelect id="headquartersCountryCode" name="headquartersCountryCode" className="mt-2" value={country} onChange={(event) => {
            const value = event.target.value;
            if (value !== "US" && value !== "CA" && value !== "MX") return;
            setCountry(value);
            setLocale((current) => current === operatingGeography[country].locale ? operatingGeography[value].locale : current);
            setTimeZone(operatingGeography[value].timeZones[0]);
          }} aria-invalid={Boolean(state.fieldErrors?.headquartersCountryCode)} aria-describedby={state.fieldErrors?.headquartersCountryCode ? "workspace-country-error" : undefined}>
            {Object.values(PRICE_BOOKS).map((book) => <option key={book.code} value={book.code}>{priceBookLabel(book)}</option>)}
          </NativeSelect>
          <FieldError id="workspace-country-error" messages={state.fieldErrors?.headquartersCountryCode} />
          {initialCountry !== country && signupIntentId ? <p className="mt-2 text-sm text-muted-foreground">{copy.priceCountryNotice(initialCountry)}</p> : null}
        </div>
        <div>
          <Label htmlFor="defaultLocale">{copy.defaultLocale}</Label>
          <NativeSelect id="defaultLocale" name="defaultLocale" className="mt-2" value={locale}
            onChange={(event) => setLocale(event.target.value)} aria-invalid={Boolean(state.fieldErrors?.defaultLocale)}
            aria-describedby={state.fieldErrors?.defaultLocale ? "workspace-locale-hint workspace-locale-error" : "workspace-locale-hint"}>
            <option value="en-US" lang="en-US">English (United States)</option>
            <option value="es-MX" lang="es-MX">Español (México)</option>
            <option value="en-CA" lang="en-CA">English (Canada)</option>
            <option value="fr-CA" lang="fr-CA">Français (Canada)</option>
          </NativeSelect>
          <p id="workspace-locale-hint" className="mt-1.5 text-xs text-muted-foreground">{copy.defaultLocaleHelp}</p>
          <FieldError id="workspace-locale-error" messages={state.fieldErrors?.defaultLocale} />
        </div>
        <div>
          <Label htmlFor="defaultTimeZone">{copy.timeZone}</Label>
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
        {reviewedConsent && !awaitingReview ? (
          <p ref={reviewInstructions} tabIndex={-1} className="text-sm font-medium">{copy.legalReviewInstructions}</p>
        ) : null}
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border bg-muted/40 p-4 text-sm leading-5">
          <input type="checkbox" name="acceptedTerms" className="mt-1 h-4 w-4 accent-primary"
            disabled={Boolean(awaitingReview)} checked={acceptedTerms}
            onChange={(event) => setAcceptedVersion(event.target.checked ? consent?.version ?? null : null)}
            aria-invalid={Boolean(state.fieldErrors?.acceptedTerms)}
            aria-describedby={[copy.legalLanguage && consentDocuments.length ? "workspace-terms-language" : null, state.fieldErrors?.acceptedTerms ? "workspace-terms-error" : null].filter(Boolean).join(" ") || undefined} />
          <span data-testid="consent-statement">
            {copy.legalAccept}{" "}
            {consentDocuments.map((document, index) => (
              <span key={document.code}>
                {index > 0 ? (index === consentDocuments.length - 1 ? copy.legalAnd : ", ") : null}
                <a href={document.route} lang={document.locale} hrefLang={document.locale} target="_blank" rel="noreferrer" className="font-medium underline" data-testid={`consent-link-${document.code}`}>
                  {document.title}
                </a>{" "}
                <span className="text-muted-foreground">(v{document.version}, {copy.legalEffective} {document.effectiveDate})</span>
              </span>
            ))}
            {" "}{consentDocuments.length ? copy.legalForWorkspace : copy.legalUnavailable}
          </span>
        </label>
        {copy.legalLanguage && consentDocuments.length ? (
          <p id="workspace-terms-language" className="text-xs text-muted-foreground">{copy.legalLanguage}</p>
        ) : null}
        {draftDocuments.length ? (
          <p className="text-xs text-warning-foreground" data-testid="consent-draft-warning">
            {copy.legalDraft(draftDocuments.map((document) => document.title).join(copy.legalAnd), draftDocuments.length)}
          </p>
        ) : null}
        <FieldError id="workspace-terms-error" messages={state.fieldErrors?.acceptedTerms} />
      </div>
      <div className="flex flex-wrap justify-end gap-3">
        <fieldset disabled={Boolean(awaitingReview || (reviewedConsent && !acceptedTerms))}>
          <SubmitButton pendingLabel={copy.pending}>{copy.createSubmit}</SubmitButton>
        </fieldset>
        {savedDraft ? <Button type="submit" name="saveDraft" value="yes" disabled={pending} variant="outline">{copy.saveDraft}</Button> : null}
      </div>
    </form>
  );
}
