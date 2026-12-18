"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { homeownerRentalSchema, rentalOperationKeySchema, spaceTypes, type HomeownerRentalInput } from "@/lib/validation/homeowner-rental";
import type { RentalBook, RentalWorkspace } from "@/lib/data/homeowner-rentals";
import { suggestedPropertyTimeZone } from "@/lib/organization/operating-geography";
import { rentalSetupFirstActions, type RentalSetupDraft } from "@/lib/validation/inventory-setup";
import type { ZodIssue } from "zod";
import { saveRentalSetupDraft } from "./draft-action";
import { RENTAL_SETUP_COPY, SPANISH_RENTAL_SUBMIT_ERRORS } from "./rental-setup-copy";
import { rentalDetailsPath, rentalLeaseSetupPath } from "../existing-renter-path";
import { rentalListingPath } from "../listing-path";

type FirstAction = typeof rentalSetupFirstActions[number];
type Attempt = { key: string; payload: HomeownerRentalInput; firstAction?: FirstAction; draftRevision?: number };
type FieldFeedback = { "aria-invalid"?: true; "aria-describedby"?: string };
const accessFields = ["entrance", "kitchen", "bathroom", "laundry"] as const;

function firstActionFrom(value: unknown): FirstAction | undefined {
  return rentalSetupFirstActions.find((action) => action === value);
}
function Field({ name, label, required = false, defaultValue, maxLength = 200, feedback }: {
  name: string; label: string; required?: boolean; defaultValue?: string; maxLength?: number; feedback?: FieldFeedback;
}) {
  return <div className="space-y-2"><Label htmlFor={name}>{label}</Label><Input id={name} name={name} required={required} defaultValue={defaultValue} maxLength={maxLength} {...feedback} /></div>;
}
/** Names a rental account after its owner ("Pat Rivera · USD"), not after the first home it was made for. */
function rentalAccountLabel(book: RentalBook, books: RentalBook[]) {
  const owner = book.entity_name?.trim();
  if (!owner) return `${book.name} · ${book.functional_currency_code}`;
  const shared = books.filter((other) => other.entity_name?.trim() === owner && other.functional_currency_code === book.functional_currency_code).length > 1;
  return `${owner} · ${book.functional_currency_code}${shared ? ` · ${book.name}` : ""}`;
}

function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function readAttempt(storageKey: string, organizationId: string, invalidMessage: string): Attempt | null {
  const raw = sessionStorage.getItem(storageKey);
  if (!raw) return null;
  const envelope = JSON.parse(raw) as { key?: unknown; payload?: unknown; firstAction?: unknown; draftRevision?: number };
  const payload = homeownerRentalSchema.safeParse(envelope?.payload);
  const key = rentalOperationKeySchema.safeParse(envelope?.key);
  if (!payload.success || !key.success || payload.data.organizationId !== organizationId) throw new Error(invalidMessage);
  const revision = envelope.draftRevision;
  const draftRevision = typeof revision === "number" && Number.isInteger(revision) && revision >= 0 ? revision : undefined;
  return { key: key.data, payload: payload.data, firstAction: firstActionFrom(envelope.firstAction), draftRevision };
}

function formFieldForIssue(issue: ZodIssue | undefined, existingProperty: boolean) {
  if (!issue) return null;
  const [section, detail] = issue.path;
  const field = issue.code === "invalid_union" && section === "property"
    ? issue.errors[existingProperty ? 0 : 1]?.[0]?.path[0] : detail;
  if (typeof field !== "string") return null;
  if (section === "space" && field === "name") return "spaceName";
  if (section === "space" && field === "type") return "spaceType";
  if (section === "property" && field === "name") return "addressLine1";
  if (section === "property" && field === "accountingBookId") return "rentalAccount";
  return field;
}

export function RentalSetupForm({ workspace, draft, operationKey, locale = "en-US" }: {
  workspace: RentalWorkspace;
  draft?: { revision: number; fields: RentalSetupDraft };
  operationKey?: string;
  locale?: AuthEntryLocale;
}) {
  const router = useRouter();
  const copy = RENTAL_SETUP_COPY[locale];
  const spanish = locale === "es-MX";
  const fields = draft?.fields;
  const [propertyId, setPropertyId] = useState(workspace.properties.find((item) => item.id === fields?.propertyId)?.id ?? "");
  const [bookId, setBookId] = useState(workspace.books.find((item) => item.id === fields?.bookId)?.id ?? "");
  const initialCountry = fields?.countryCode ?? workspace.organization?.headquartersCountryCode ?? "US";
  const [country, setCountry] = useState(initialCountry);
  const [timeZone, setTimeZone] = useState(fields?.timeZone ?? suggestedPropertyTimeZone(initialCountry, workspace.organization ?? undefined));
  const [draftRevision, setDraftRevision] = useState(draft?.revision);
  const [draftMessage, setDraftMessage] = useState<string | null>(null);
  const [review, setReview] = useState<Attempt | null>(null);
  const [locked, setLocked] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const disabled = workspace.mode !== "ready" || !workspace.actorId || !workspace.organization;
  const organizationId = workspace.organization?.organizationId ?? "";
  const storageKey = `crecy:rental-setup:${workspace.actorId}:${organizationId}`;
  // Offer "Resume pending setup" only when this browser tab actually holds an unconfirmed attempt.
  const hasPendingAttempt = useSyncExternalStore(subscribeToStorage,
    () => sessionStorage.getItem(storageKey) !== null, () => false);
  const text = (data: FormData, key: string) => String(data.get(key) ?? "").trim();
  const feedback = (name: string): FieldFeedback => name === invalidField
    ? { "aria-invalid": true, "aria-describedby": "rental-setup-error" } : {};
  const caughtMessage = (caught: unknown, fallback: string) => caught instanceof Error
    && (!spanish || caught.message === copy.invalidSaved) ? caught.message : fallback;

  useEffect(() => {
    if (spanish && error) errorRef.current?.focus();
  }, [error, spanish]);
  function restore() {
    if (disabled) return;
    setInvalidField(null);
    try {
      const saved = readAttempt(storageKey, organizationId, copy.invalidSaved);
      if (!saved) { setError(copy.noPending); return; }
      setReview(saved); setLocked(true); setError(copy.unconfirmedEarlier);
    } catch (caught) { setError(caughtMessage(caught, copy.savedUnavailable)); }
  }
  function prepare(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || inFlight.current) return;
    setError(null);
    setInvalidField(null);
    try {
      const saved = readAttempt(storageKey, organizationId, copy.invalidSaved);
      if (saved) { setReview(saved); setLocked(true); setError(copy.resolveEarlier); return; }
      const form = new FormData(event.currentTarget);
      const property = propertyId ? { kind: "existing", propertyId } : {
        kind: "new", accountingBookId: bookId || null,
        legalName: text(form, "legalName"), entityType: text(form, "entityType") || "individual",
        name: (text(form, "propertyName") || text(form, "addressLine1")).slice(0, 160),
        addressLine1: text(form, "addressLine1"), addressLine2: text(form, "addressLine2"),
        locality: text(form, "locality"), subdivisionCode: text(form, "subdivisionCode"),
        postalCode: text(form, "postalCode"), countryCode: text(form, "countryCode"), timeZone: text(form, "timeZone"),
      };
      const parsed = homeownerRentalSchema.safeParse({ organizationId, property, space: {
        name: text(form, "spaceName"), type: text(form, "spaceType"),
        bedrooms: text(form, "bedrooms") ? Number(text(form, "bedrooms")) : null,
        bathrooms: text(form, "bathrooms") ? Number(text(form, "bathrooms")) : null,
        entrance: text(form, "entrance"), kitchen: text(form, "kitchen"),
        bathroom: text(form, "bathroom"), laundry: text(form, "laundry"),
        utilitiesNotes: text(form, "utilitiesNotes"), parkingNotes: text(form, "parkingNotes"),
      } });
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        if (spanish) {
          const field = formFieldForIssue(issue, Boolean(propertyId));
          const labels: Record<string, string> = { ...copy.fields, propertyId: copy.property, rentalAccount: copy.account };
          const label = field ? labels[field] : undefined;
          setInvalidField(label ? field : null);
          setError(label ? `Revisa el campo «${label}».` : copy.checkDetails);
        } else {
          setError(issue?.message ?? copy.checkDetails);
        }
        return;
      }
      setReview({ key: operationKey ?? crypto.randomUUID(), payload: parsed.data,
        firstAction: firstActionFrom(form.get("firstAction")), draftRevision });
    } catch (caught) { setError(caughtMessage(caught, copy.storageUnavailable)); }
  }
  async function saveDraft() {
    if (!formRef.current || operationKey === undefined || draftRevision === undefined || disabled || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    setInvalidField(null);
    setDraftMessage(null);
    try {
      const result = await saveRentalSetupDraft(organizationId, draftRevision, operationKey, new FormData(formRef.current));
      if ("error" in result) {
        setError(result.error);
      } else {
        setDraftRevision(result.revision);
        setDraftMessage(copy.draftSaved);
      }
    } catch {
      setError(copy.draftConnection);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  async function submit() {
    if (!review || disabled || inFlight.current) return;
    inFlight.current = true; setPending(true); setError(null);
    setInvalidField(null);
    try {
      // Retain the exact submitted payload and key before any write, including across a reload.
      sessionStorage.setItem(storageKey, JSON.stringify(review));
      setLocked(true);
      const headers: Record<string, string> = { "content-type": "application/json", "idempotency-key": review.key };
      if (review.draftRevision !== undefined) {
        headers["x-crecy-setup-revision"] = String(review.draftRevision);
        if (review.firstAction) headers["x-crecy-first-action"] = review.firstAction;
      }
      const response = await fetch("/api/v1/homeowner-rentals", { method: "POST",
        headers, body: JSON.stringify(review.payload),
      });
      const result = await response.json() as { unitId?: string; error?: string; code?: string };
      if (!response.ok) {
        if ([400, 401, 403, 422].includes(response.status) || result.code === "INVENTORY_SETUP_CHANGED") {
          sessionStorage.removeItem(storageKey); setLocked(false);
        }
        const localized = spanish && result.error && Object.hasOwn(SPANISH_RENTAL_SUBMIT_ERRORS, result.error)
          ? SPANISH_RENTAL_SUBMIT_ERRORS[result.error] : null;
        setError(spanish ? localized ?? copy.resultUnconfirmed : result.error ?? copy.resultUnconfirmed);
        return;
      }
      const unitId = rentalOperationKeySchema.safeParse(result.unitId);
      if (!unitId.success) { setError(copy.resultIncomplete); return; }
      sessionStorage.removeItem(storageKey);
      const destination = review.firstAction === "existing_renter" ? rentalLeaseSetupPath(unitId.data, locale)
        : review.firstAction === "find_renter" ? rentalListingPath(unitId.data, locale) : rentalDetailsPath(unitId.data, locale);
      router.replace(destination); router.refresh();
    } catch (caught) { setError(caughtMessage(caught, copy.interrupted)); }
    finally { inFlight.current = false; setPending(false); }
  }

  return <form ref={formRef} onSubmit={prepare} noValidate={spanish} className="space-y-7">
    <input type="hidden" name="lang" value={locale} />
    {disabled && <p className="rounded-lg border p-4 text-sm">{copy.preview}</p>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground">{copy.privateSetup}</p>
      {hasPendingAttempt && !review ? <Button type="button" variant="ghost" size="sm" disabled={disabled || pending} onClick={restore}>{copy.resume}</Button> : null}
    </div>
    <fieldset disabled={pending || !!review} className="min-w-0 space-y-7">
      {!workspace.units.length ? (
        <section className="space-y-2 rounded-xl border bg-card p-5 sm:p-6">
          <Label htmlFor="first-action">{copy.nextLabel}</Label>
          <NativeSelect id="first-action" name="firstAction" defaultValue={fields?.firstAction ?? ""}>
            <option value="">{copy.chooseNext}</option>
            <option value="later">{copy.nextChoices.later}</option>
            <option value="existing_renter">{copy.nextChoices.existing_renter}</option>
            <option value="find_renter">{copy.nextChoices.find_renter}</option>
          </NativeSelect>
        </section>
      ) : null}
      <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6">
        <h2 className="text-xl font-semibold">{copy.location}</h2>
        {workspace.properties.length > 0 && <div className="space-y-2">
          <Label htmlFor="propertyId">{copy.property}</Label>
          <NativeSelect id="propertyId" name="propertyId" value={propertyId} onChange={(event) => setPropertyId(event.target.value)} {...feedback("propertyId")}>
            <option value="">{copy.newProperty}</option>
            {workspace.properties.map((property) => <option key={property.id} value={property.id}>{property.name} — {property.address_line1}</option>)}
          </NativeSelect>
          <p className="text-sm text-muted-foreground">{copy.propertyHelp}</p>
        </div>}
        {!propertyId && <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field name="addressLine1" label={copy.fields.addressLine1} defaultValue={fields?.addressLine1} feedback={feedback("addressLine1")} required />
          </div>
          <Field name="addressLine2" label={copy.fields.addressLine2} defaultValue={fields?.addressLine2} feedback={feedback("addressLine2")} />
          <Field name="propertyName" label={copy.fields.propertyName} maxLength={160} defaultValue={fields?.propertyName} feedback={feedback("propertyName")} />
          <Field name="locality" label={copy.fields.locality} required maxLength={100} defaultValue={fields?.locality} feedback={feedback("locality")} />
          <Field name="subdivisionCode" label={copy.fields.subdivisionCode} required maxLength={100} defaultValue={fields?.subdivisionCode} feedback={feedback("subdivisionCode")} />
          <Field name="postalCode" label={copy.fields.postalCode} required maxLength={30} defaultValue={fields?.postalCode} feedback={feedback("postalCode")} />
          <div className="space-y-2">
            <Label htmlFor="countryCode">{copy.fields.countryCode}</Label>
            <NativeSelect name="countryCode" id="countryCode" value={country} onChange={(event) => {
              const next = event.target.value;
              if (next !== "US" && next !== "CA" && next !== "MX") return;
              setCountry(next);
              setTimeZone(suggestedPropertyTimeZone(next, workspace.organization ?? undefined));
            }} {...feedback("countryCode")}>
              {Object.entries(copy.countries).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="timeZone">{copy.fields.timeZone}</Label>
            <Input id="timeZone" name="timeZone" required value={timeZone} maxLength={80} onChange={(event) => setTimeZone(event.target.value)} {...feedback("timeZone")} />
            <p className="text-sm text-muted-foreground">{copy.timeZoneHelp}</p>
          </div>
        </div>}
      </section>
      {!propertyId && <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6">
        <h2 className="text-xl font-semibold">{copy.operator}</h2>
        {workspace.books.length > 0 && <div className="space-y-2">
          <Label htmlFor="rentalAccount">{copy.account}</Label>
          <NativeSelect id="rentalAccount" name="bookId" value={bookId} onChange={(event) => setBookId(event.target.value)} {...feedback("rentalAccount")}>
            <option value="">{copy.newAccount}</option>
            {workspace.books.map((book) => <option key={book.id} value={book.id}>{rentalAccountLabel(book, workspace.books)}</option>)}
          </NativeSelect>
        </div>}
        {!bookId && <div className="grid gap-4 sm:grid-cols-2">
          <Field name="legalName" label={copy.fields.legalName} required defaultValue={fields?.legalName} feedback={feedback("legalName")} />
          <div className="space-y-2">
            <Label htmlFor="entityType">{copy.fields.entityType}</Label>
            <NativeSelect name="entityType" id="entityType" defaultValue={fields?.entityType ?? "individual"} {...feedback("entityType")}>
              {Object.entries(copy.entityTypes).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </NativeSelect>
          </div>
        </div>}
        <p className="text-sm leading-6 text-muted-foreground">{copy.operatorHelp}</p>
      </section>}
      <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6">
        <h2 className="text-xl font-semibold">{copy.space}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="spaceName" label={copy.fields.spaceName} required maxLength={80} defaultValue={fields?.spaceName} feedback={feedback("spaceName")} />
          <div className="space-y-2">
            <Label htmlFor="spaceType">{copy.fields.spaceType}</Label>
            <NativeSelect id="spaceType" name="spaceType" defaultValue={fields?.spaceType ?? "basement"} {...feedback("spaceType")}>
              {spaceTypes.map((value) => <option key={value} value={value}>{copy.spaceTypes[value]}</option>)}
            </NativeSelect>
          </div>
          {(["bedrooms", "bathrooms"] as const).map((name) => <div key={name} className="space-y-2">
            <Label htmlFor={name} className={spanish ? undefined : "capitalize"}>{copy.fields[name]}</Label>
            <Input name={name} id={name} type="number" min="0" max="50" step="0.5" defaultValue={fields?.[name]} {...feedback(name)} />
          </div>)}
          {accessFields.map((name) => <div key={name} className="space-y-2">
            <Label htmlFor={name} className={spanish ? undefined : "capitalize"}>{copy.fields[name]}</Label>
            <NativeSelect name={name} id={name} required defaultValue={fields?.[name] ?? ""} {...feedback(name)}>
              <option value="" disabled>{copy.accessPrompt}</option>
              {Object.entries(copy.access).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </NativeSelect>
          </div>)}
          <div className="sm:col-span-2"><Field name="utilitiesNotes" label={copy.fields.utilitiesNotes} maxLength={500} defaultValue={fields?.utilitiesNotes} feedback={feedback("utilitiesNotes")} /></div>
          <div className="sm:col-span-2"><Field name="parkingNotes" label={copy.fields.parkingNotes} maxLength={500} defaultValue={fields?.parkingNotes} feedback={feedback("parkingNotes")} /></div>
        </div>
      </section>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={disabled} className="w-full sm:w-auto">{copy.reviewSetup}</Button>
        {draft ? <Button type="button" variant="outline" disabled={disabled || locked} onClick={saveDraft}>{copy.saveDraft}</Button> : null}
      </div>
      {draftMessage ? <p role="status" className="text-sm text-muted-foreground">{draftMessage}</p> : null}
    </fieldset>
    {review && <section aria-label={copy.reviewSetup} className="space-y-4 rounded-xl border border-primary/30 bg-card p-5 sm:p-6">
      <h2 className="text-xl font-semibold">{copy.review}</h2>
      <dl className="space-y-2 text-sm">
        <div><dt className="text-muted-foreground">{copy.rental}</dt><dd className="break-words font-medium">{review.payload.space.name} · {copy.spaceTypes[review.payload.space.type]}</dd></div>
        <div><dt className="text-muted-foreground">{copy.property}</dt><dd className="break-words">{review.payload.property.kind === "new"
          ? `${review.payload.property.addressLine1}, ${review.payload.property.locality} · ${review.payload.property.timeZone}`
          : workspace.properties.find((property) => property.id === (review.payload.property.kind === "existing" ? review.payload.property.propertyId : ""))?.address_line1 ?? copy.existingProperty}</dd></div>
        {accessFields.map((key) => <div key={key} className="flex justify-between gap-3">
          <dt className={spanish ? "text-muted-foreground" : "capitalize text-muted-foreground"}>{copy.areas[key]}</dt><dd>{copy.access[review.payload.space[key]]}</dd>
        </div>)}
        <div><dt className="text-muted-foreground">{copy.nextStep}</dt><dd>{copy.nextDescription[review.firstAction ?? "later"]}</dd></div>
      </dl>
      <p className="text-sm leading-6 text-muted-foreground">{copy.reviewDetails}</p>
      <div className="flex flex-wrap gap-3">
        <Button type="button" onClick={submit} disabled={pending || disabled}>{pending ? copy.saving : locked ? copy.retry : copy.create}</Button>
        <Button type="button" variant="outline" disabled={locked || pending} onClick={() => { setReview(null); setError(null); }}>{copy.edit}</Button>
        <Button asChild variant="ghost"><Link href={spanish ? "/app/rentals?lang=es-MX" : "/app/rentals"}>{copy.checkRentals}</Link></Button>
      </div>
    </section>}
    {error && <p id="rental-setup-error" ref={errorRef} tabIndex={-1} role="alert" className="rounded-lg border border-destructive/40 p-4 text-sm">{error}</p>}
  </form>;
}
