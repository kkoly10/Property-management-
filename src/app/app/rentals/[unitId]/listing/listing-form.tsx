"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, EyeOff, ImagePlus, Link2, Pause, RotateCcw, Search, Send, XCircle } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApplicationRequirements } from "@/components/rentals/application-requirements";
import { createClient } from "@/lib/supabase/client";
import { exactMoneyMinor } from "@/lib/validation/homeowner-lease";
import {
  applicationEvidenceTypes, applicationRequirementsSnapshotSchema,
  LISTING_ALTERNATIVES_MAX_LENGTH, LISTING_CRITERIA_MAX_LENGTH,
  rentalListingPublicationReceiptSchema, rentalListingPublicationStateSchema,
  rentalListingPublishActorHeader, rentalListingPublishReceiptHeader, rentalListingPublishRejectionHeader,
  rentalListingStatusReceiptSchema,
  type ApplicationEvidenceType, type ApplicationRequirementsInput,
  type RentalListingPublicationReceipt, type RentalListingPublicationState, type RentalListingPublicationTarget,
} from "@/lib/validation/rental-listing";
import type { ListingPhotoOption, RentalListingRow } from "@/lib/data/rental-listings";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { RENTAL_DISCOVERY_ENABLED } from "@/lib/marketing/rental-discovery";
import { offeredEvidenceTypes } from "@/lib/validation/rental-evidence";
import { mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";
import { rentalListingPath } from "../../listing-path";
import { LISTING_DRAFT_COPY, SPANISH_LISTING_ERRORS } from "./listing-draft-copy";

type FormState = {
  title: string; summary: string; rentAmount: string; availableOn: string;
  leaseTermText: string; petsText: string; utilitiesText: string; parkingText: string;
  criteriaText: string; requiredDocumentTypes: ApplicationEvidenceType[]; acceptedAlternatives: string;
};
type ListingResponse = z.infer<typeof responseSchema>;
type PublicationAttempt = RentalListingPublicationTarget & { key: string; publicId: string; expectedVersion: number; availableOn: string };
type PublicationRecovery =
  | { phase: "receipt"; attempt: PublicationAttempt }
  | { phase: "readback"; attempt: PublicationAttempt; receipt: RentalListingPublicationReceipt }
  | { phase: "changed"; attempt: PublicationAttempt; current: RentalListingPublicationState };

class RequestFailure extends Error {
  constructor(message: string, public status: number) { super(message); }
}
type DraftField = "rentAmount" | "title" | "availableOn";
class DraftInputError extends Error {
  constructor(public field: DraftField) { super(field); }
}

function listingError(caught: unknown, locale: AuthEntryLocale, fallback: string) {
  if (!(caught instanceof Error)) return fallback;
  return locale === "es-MX" ? SPANISH_LISTING_ERRORS.get(caught.message) ?? fallback : caught.message;
}

async function jsonRequest(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = typeof body === "object" && body && "error" in body ? String(body.error) : "The request could not be completed.";
    throw new RequestFailure(message, response.status);
  }
  return body;
}

const responseSchema = rentalListingStatusReceiptSchema.extend({
  photoCount: z.number().int().nonnegative().optional(), previousPublicId: z.uuid().optional(),
  discoveredAt: z.string().nullable().optional(),
  applicationRequirements: applicationRequirementsSnapshotSchema.nullable().optional(),
});
const listingStatusEndpoint = "/api/v1/rental-listings/status";
const imageTypes = ["image/png", "image/jpeg"];

function initialForm(listing: RentalListingRow | null, unitName: string, setupNotes?: { utilities: string; parking: string }): FormState {
  return {
    title: listing?.title ?? unitName,
    summary: listing?.summary ?? "",
    rentAmount: listing ? (listing.rent_amount_minor / 100).toFixed(2) : "",
    availableOn: listing?.available_on ?? "",
    leaseTermText: listing?.lease_term_text ?? "",
    petsText: listing?.pets_text ?? "",
    utilitiesText: listing?.utilities_text ?? setupNotes?.utilities ?? "",
    parkingText: listing?.parking_text ?? setupNotes?.parking ?? "",
    criteriaText: listing?.application_requirements?.criteriaText ?? "",
    requiredDocumentTypes: listing?.application_requirements?.requiredDocumentTypes ?? [],
    acceptedAlternatives: listing?.application_requirements?.acceptedAlternatives ?? "",
  };
}

function currentRequirements(form: FormState): ApplicationRequirementsInput | null {
  const criteriaText = form.criteriaText.trim();
  const acceptedAlternatives = form.acceptedAlternatives.trim();
  const requiredDocumentTypes = applicationEvidenceTypes.filter((type) => form.requiredDocumentTypes.includes(type));
  if (!criteriaText && !acceptedAlternatives && requiredDocumentTypes.length === 0) return null;
  return { criteriaText, requiredDocumentTypes, acceptedAlternatives };
}

export function RentalListingForm({
  organizationId, actorId, unitId, unitName, currencyCode, initialListing, initialPhotos, shareOrigin, disabled, canApply = true,
  inventoryBlocked = false, locale = "en-US", setupNotes,
}: {
  organizationId: string; actorId: string | null; unitId: string; unitName: string; currencyCode: string;
  initialListing: RentalListingRow | null; initialPhotos: ListingPhotoOption[];
  shareOrigin: string; disabled: boolean; canApply?: boolean; inventoryBlocked?: boolean; locale?: AuthEntryLocale;
  setupNotes?: { utilities: string; parking: string };
}) {
  const copy = LISTING_DRAFT_COPY[locale];
  const spanish = locale === "es-MX";
  const [form, setForm] = useState(() => initialForm(initialListing, unitName, setupNotes));
  const [listing, setListing] = useState(initialListing);
  const [photos, setPhotos] = useState(initialPhotos);
  const [selectedIds, setSelectedIds] = useState(() => new Set(initialPhotos.filter((photo) => photo.attached).map((photo) => photo.versionId)));
  const [altText, setAltText] = useState<Record<string, string>>(() => Object.fromEntries(initialPhotos.map((photo) => [photo.versionId, photo.altText])));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<DraftField | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState<"save" | "status" | "rotate" | "visibility" | null>(null);
  const [publication, setPublication] = useState<PublicationRecovery | null>(null);
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const operationRef = useRef<{ key: string; body: unknown } | null>(null);
  const statusOperationRef = useRef<{ key: string; body: unknown; status: "paused" | "closed" } | null>(null);
  const publicationInFlight = useRef(false);
  const rotateOperationRef = useRef<{ key: string; body: unknown } | null>(null);
  const visibilityOperationRef = useRef<{ key: string; body: unknown; visibility: "unlisted" | "discoverable" } | null>(null);
  const versionRef = useRef(initialListing?.version ?? 0);
  const shareUrl = listing && !publication && !inventoryBlocked ? `${shareOrigin}/l/${listing.public_id}` : null;
  const interactionLocked = disabled || busy || uncertain !== null || publication !== null;
  const publicationScopeChanged = publication && (publication.attempt.actorId !== actorId
    || publication.attempt.organizationId !== organizationId || publication.attempt.unitId !== unitId
    || publication.attempt.listingId !== listing?.id || publication.attempt.publicId !== listing?.public_id);
  const applicationRequirements = currentRequirements(form);
  const privateStatus = listing?.status === "draft";
  const fieldError = (field: DraftField) => invalidField === field
    ? { "aria-invalid": true as const, "aria-describedby": "listing-error" } : {};

  useEffect(() => {
    if (spanish && error) errorRef.current?.focus();
  }, [error, spanish]);

  function edit<K extends keyof FormState>(key: K, value: FormState[K]) {
    if (uncertain || publication || publicationInFlight.current) return;
    operationRef.current = null;
    statusOperationRef.current = null;
    rotateOperationRef.current = null;
    visibilityOperationRef.current = null;
    setForm((current) => ({ ...current, [key]: value }));
    setDirty(true); setError(null); setMessage(null); setInvalidField(null);
  }
  function togglePhoto(versionId: string) {
    if (uncertain || publication || publicationInFlight.current) return;
    operationRef.current = null;
    statusOperationRef.current = null;
    rotateOperationRef.current = null;
    visibilityOperationRef.current = null;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(versionId)) next.delete(versionId); else next.add(versionId);
      return next;
    });
    setDirty(true); setError(null); setMessage(null);
  }
  function applyResult(result: ListingResponse) {
    versionRef.current = result.version;
    setListing((current) => ({
      ...(current ?? {
        id: result.listingId, organization_id: organizationId, property_id: "", unit_id: unitId,
        title: form.title, summary: form.summary, rent_amount_minor: exactMoneyMinor(form.rentAmount) ?? 0,
        currency_code: currencyCode, available_on: form.availableOn, lease_term_text: form.leaseTermText,
        pets_text: form.petsText, utilities_text: form.utilitiesText, parking_text: form.parkingText,
        published_at: null, discovered_at: null,
      }),
      id: result.listingId, public_id: result.publicId, status: result.status,
      visibility: result.visibility, version: result.version,
      discovered_at: result.discoveredAt ?? null,
      title: form.title, summary: form.summary,
      rent_amount_minor: exactMoneyMinor(form.rentAmount) ?? 0, available_on: form.availableOn,
      lease_term_text: form.leaseTermText, pets_text: form.petsText,
      utilities_text: form.utilitiesText, parking_text: form.parkingText,
      application_requirements: result.applicationRequirements === undefined
        ? current?.application_requirements ?? null : result.applicationRequirements,
    }));
  }
  function cleanSelectedPhotos() {
    return photos.filter((photo) => selectedIds.has(photo.versionId) && photo.status === "clean");
  }
  function saveBody() {
    const rentAmountMinor = exactMoneyMinor(form.rentAmount);
    if (rentAmountMinor === null || rentAmountMinor < 0) throw new DraftInputError("rentAmount");
    if (!form.title.trim()) throw new DraftInputError("title");
    if (!z.iso.date().safeParse(form.availableOn).success) throw new DraftInputError("availableOn");
    return {
      organizationId, unitId, expectedVersion: versionRef.current,
      details: {
        title: form.title.trim(), summary: form.summary, rentAmountMinor, availableOn: form.availableOn,
        leaseTermText: form.leaseTermText, petsText: form.petsText,
        utilitiesText: form.utilitiesText, parkingText: form.parkingText, visibility: "unlisted",
        ...((canApply && (applicationRequirements || listing?.application_requirements))
          ? { applicationRequirements } : {}),
        photos: cleanSelectedPhotos().map((photo) => ({
          documentVersionId: photo.versionId, altText: altText[photo.versionId] ?? "",
        })),
      },
    };
  }

  async function saveDraft() {
    if (disabled || busy || publication || publicationInFlight.current || (uncertain !== null && uncertain !== "save")) return;
    setBusy(true); setError(null); setMessage(null); setInvalidField(null);
    try {
      operationRef.current ??= { body: saveBody(), key: crypto.randomUUID() };
      const operation = operationRef.current;
      const result = responseSchema.parse(await jsonRequest("/api/v1/rental-listings", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": operation.key },
        body: JSON.stringify(operation.body),
      }));
      applyResult(result);
      operationRef.current = null;
      setUncertain(null);
      setDirty(false);
      setMessage(copy.saved);
      router.refresh();
    } catch (caught) {
      if (caught instanceof DraftInputError) {
        setInvalidField(caught.field);
        setError(copy.errors[caught.field]);
        return;
      }
      const definite = caught instanceof RequestFailure && caught.status < 500;
      if (definite) {
        operationRef.current = null;
        setUncertain(null);
      } else {
        setUncertain("save");
      }
      setError(definite ? listingError(caught, locale, copy.saveRejected) : copy.saveUnconfirmed);
    } finally { setBusy(false); }
  }

  async function publish() {
    if (inventoryBlocked || disabled || busy || dirty || !listing || !actorId || uncertain || publicationInFlight.current
      || publicationScopeChanged || publication?.phase === "changed" || (!publication && !publishReady)) return;
    let recovery: Exclude<PublicationRecovery, { phase: "changed" }> = publication ?? {
      phase: "receipt",
      attempt: { key: crypto.randomUUID(), actorId, organizationId, unitId, listingId: listing.id,
        publicId: listing.public_id, expectedVersion: versionRef.current, availableOn: listing.available_on },
    };
    const { key, actorId: expectedActor, organizationId: org, unitId: unit, listingId, publicId, expectedVersion, availableOn } = recovery.attempt;
    const actorHeader = { [rentalListingPublishActorHeader]: expectedActor };
    publicationInFlight.current = true;
    setPublication(recovery); setBusy(true); setError(null); setMessage(null);
    try {
      if (recovery.phase === "receipt") {
        const response = await fetch(listingStatusEndpoint, { cache: "no-store", method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": key, ...actorHeader },
          body: JSON.stringify({ organizationId: org, listingId, expectedVersion, status: "published" }),
        });
        const body: unknown = await response.json();
        if (!publication && response.status >= 400 && response.status < 500
          && response.headers.get(rentalListingPublishRejectionHeader) === "true") {
          const rejection = z.object({ error: z.string() }).safeParse(body);
          setPublication(null);
          setError(rejection.success ? listingError(new Error(rejection.data.error), locale, copy.statusRejected) : copy.statusRejected);
          return;
        }
        const result = rentalListingPublicationReceiptSchema.safeParse(body);
        if (response.status !== 200 || response.headers.get(rentalListingPublishReceiptHeader) !== key
          || !result.success || result.data.listingId !== listingId || result.data.publicId !== publicId
          || result.data.version !== expectedVersion + 1) return;
        recovery = { phase: "readback", attempt: recovery.attempt, receipt: result.data };
        setPublication(recovery);
      }
      const query = new URLSearchParams({ organizationId: org, unitId: unit, listingId });
      const response = await fetch(`${listingStatusEndpoint}?${query}`, { cache: "no-store", headers: actorHeader, method: "GET" });
      if (response.status !== 200) return;
      const current = rentalListingPublicationStateSchema.parse(await response.json());
      if (current.listingId !== listingId) return;
      if (current.inventoryBlocked || current.version > recovery.receipt.version) {
        setPublication({ phase: "changed", attempt: recovery.attempt, current });
        return;
      }
      if (current.version !== recovery.receipt.version || current.status !== recovery.receipt.status
        || current.visibility !== recovery.receipt.visibility || current.publicId !== publicId || current.availableOn !== availableOn) return;
      applyResult(recovery.receipt);
      setPublication(null);
      setMessage(copy.statusUpdated.published);
    } catch {
      // A confirmed receipt stays recorded while only the current read is retried.
    } finally { publicationInFlight.current = false; setBusy(false); }
  }

  async function changeStatus(status: "paused" | "closed") {
    if (disabled || busy || dirty || !listing || publication || publicationInFlight.current
      || (uncertain !== null && uncertain !== "status")) return;
    if (!statusOperationRef.current) {
      if (status === "closed" && !window.confirm(copy.closePrompt)) return;
      statusOperationRef.current = {
        key: crypto.randomUUID(),
        status,
        body: { organizationId, listingId: listing.id, expectedVersion: versionRef.current, status },
      };
    } else if (statusOperationRef.current.status !== status) {
      return;
    }
    const operation = statusOperationRef.current;
    setBusy(true); setError(null); setMessage(null);
    try {
      const result = responseSchema.parse(await jsonRequest(listingStatusEndpoint, {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": operation.key },
        body: JSON.stringify(operation.body),
      }));
      applyResult(result);
      statusOperationRef.current = null;
      setUncertain(null);
      setMessage(copy.statusUpdated[status]);
      if (status === "closed") router.refresh();
    } catch (caught) {
      const definite = caught instanceof RequestFailure && caught.status < 500;
      if (definite) {
        statusOperationRef.current = null;
        setUncertain(null);
      } else {
        setUncertain("status");
      }
      setError(definite ? listingError(caught, locale, copy.statusRejected) : copy.statusUnconfirmed);
    } finally { setBusy(false); }
  }

  async function rotateLink() {
    if (disabled || busy || dirty || !listing || publication || publicationInFlight.current || listing.status === "closed"
      || (uncertain !== null && uncertain !== "rotate")) return;
    if (!rotateOperationRef.current) {
      if (!window.confirm(copy.replacePrompt)) return;
      rotateOperationRef.current = {
        key: crypto.randomUUID(),
        body: { organizationId, listingId: listing.id, expectedVersion: versionRef.current },
      };
    }
    const operation = rotateOperationRef.current;
    setBusy(true); setError(null); setMessage(null);
    try {
      const result = responseSchema.parse(await jsonRequest("/api/v1/rental-listings/rotate", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": operation.key },
        body: JSON.stringify(operation.body),
      }));
      applyResult(result);
      rotateOperationRef.current = null;
      setUncertain(null);
      setMessage(copy.replaceSuccess);
    } catch (caught) {
      const definite = caught instanceof RequestFailure && caught.status < 500;
      if (definite) {
        rotateOperationRef.current = null;
        setUncertain(null);
      } else {
        setUncertain("rotate");
      }
      setError(definite ? listingError(caught, locale, copy.replaceRejected) : copy.replaceUnconfirmed);
    } finally { setBusy(false); }
  }

  async function changeVisibility(visibility: "unlisted" | "discoverable") {
    if ((inventoryBlocked && visibility === "discoverable") || disabled || busy || dirty || !listing
      || publication || publicationInFlight.current || listing.status !== "published"
      || (uncertain !== null && uncertain !== "visibility")) return;
    if (!visibilityOperationRef.current) {
      visibilityOperationRef.current = {
        key: crypto.randomUUID(),
        visibility,
        body: { organizationId, listingId: listing.id, expectedVersion: versionRef.current, visibility },
      };
    } else if (visibilityOperationRef.current.visibility !== visibility) {
      return;
    }
    const operation = visibilityOperationRef.current;
    setBusy(true); setError(null); setMessage(null);
    try {
      const result = responseSchema.parse(await jsonRequest("/api/v1/rental-listings/visibility", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": operation.key },
        body: JSON.stringify(operation.body),
      }));
      applyResult(result);
      visibilityOperationRef.current = null;
      setUncertain(null);
      setMessage(visibility === "discoverable" ? copy.discovery.added : copy.discovery.removed);
    } catch (caught) {
      const definite = caught instanceof RequestFailure && caught.status < 500;
      if (definite) {
        visibilityOperationRef.current = null;
        setUncertain(null);
      } else {
        setUncertain("visibility");
      }
      setError(definite ? listingError(caught, locale, copy.discovery.rejected) : copy.discovery.unconfirmed);
    } finally { setBusy(false); }
  }

  async function uploadPhoto() {
    const file = fileRef.current?.files?.[0];
    if (disabled || busy || uncertain || publication || publicationInFlight.current || !file) return;
    if (!imageTypes.includes(file.type) || file.size <= 0 || file.size > 25 * 1024 * 1024) {
      setError(copy.photoType); return;
    }
    setBusy(true); setError(null); setMessage(null);
    try {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const checksum = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const grant = z.object({ grantId: z.uuid(), uploadUrl: z.url(), storagePath: z.string().min(1) })
        .parse(await jsonRequest("/api/v1/documents/upload-grants", {
          method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          body: JSON.stringify({
            organizationId, parent: { type: "unit", id: unitId }, documentType: "rental_listing_photo",
            title: `Listing photo — ${file.name}`.slice(0, 200),
            originalFilename: file.name, mimeType: file.type, sizeBytes: file.size,
          }),
        }));
      const token = new URL(grant.uploadUrl).searchParams.get("token");
      if (!token) throw new Error("The private upload could not be prepared.");
      const uploaded = await createClient().storage.from("private-documents")
        .uploadToSignedUrl(grant.storagePath, token, file, { contentType: file.type });
      if (uploaded.error) throw uploaded.error;
      const finalized = z.object({ documentId: z.uuid(), versionId: z.uuid() })
        .parse(await jsonRequest("/api/v1/documents/finalize", {
          method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          body: JSON.stringify({ grantId: grant.grantId, sha256Hex: checksum }),
        }));
      setPhotos((current) => [{
        versionId: finalized.versionId, documentId: finalized.documentId, status: "quarantined",
        originalFilename: file.name, mimeType: file.type, uploadedAt: new Date().toISOString(),
        altText: "", sortOrder: null, attached: false,
      }, ...current]);
      if (fileRef.current) fileRef.current.value = "";
      setMessage(copy.photoReceived);
    } catch (caught) {
      setError(listingError(caught, locale, copy.photoFailure));
    } finally { setBusy(false); }
  }

  const pendingDocumentIds = [...new Set(
    photos.filter((photo) => !["clean", "rejected"].includes(photo.status)).map((photo) => photo.documentId),
  )].sort().join(",");

  useEffect(() => {
    if (disabled || !pendingDocumentIds) return;
    let stopped = false; let attempts = 0;
    const ids = pendingDocumentIds.split(",");
    const poll = async () => {
      if (stopped || ++attempts > 60) return;
      try {
        const result = z.object({ versions: z.array(z.object({
          documentId: z.uuid(), uploadStatus: z.string(), filename: z.string().nullable(),
        })) }).parse(await (await fetch(`/api/v1/documents/scan-status?ids=${encodeURIComponent(ids.join(","))}`, { cache: "no-store" })).json());
        const statuses = new Map(result.versions.map((row) => [row.documentId, row.uploadStatus]));
        if (!stopped) {
          setPhotos((current) => {
            let changed = false;
            const next = current.map((photo) => {
              const status = statuses.get(photo.documentId) ?? photo.status;
              if (status !== photo.status) changed = true;
              return status === photo.status ? photo : { ...photo, status };
            });
            return changed ? next : current;
          });
        }
      } catch { /* Manual save remains available; a poll failure never mutates the listing. */ }
    };
    void poll();
    const timer = setInterval(poll, 5000);
    return () => { stopped = true; clearInterval(timer); };
  }, [disabled, pendingDocumentIds]);

  const selectedCleanCount = cleanSelectedPhotos().length;
  const publishReady = Boolean(listing && !dirty && form.summary.trim().length >= 20 && selectedCleanCount >= 1);

  return (
    <div lang={locale} className="space-y-8">
      {disabled ? (
        <Alert>
          <AlertTitle>{copy.preview}</AlertTitle>
          <AlertDescription>{copy.previewHint}</AlertDescription>
        </Alert>
      ) : null}
      {error ? <Alert variant="destructive" ref={errorRef} tabIndex={-1}>
        <AlertTitle>{uncertain ? copy.unknownResult : copy.error}</AlertTitle>
        <AlertDescription id="listing-error">{error}</AlertDescription>
      </Alert> : null}
      {uncertain ? (
        <Alert>
          <AlertTitle>{copy.recoverTitle}</AlertTitle>
          <AlertDescription>
            {copy.recover(copy.operations[uncertain])}
          </AlertDescription>
        </Alert>
      ) : null}
      {publication ? (
        <Alert>
          <AlertTitle>{
            publicationScopeChanged ? copy.publication.scopeChanged : busy ? copy.publication.checking
              : publication.phase === "receipt" ? copy.unknownResult
              : publication.phase === "readback" ? copy.publication.readUnavailable
                : publication.current.inventoryBlocked ? copy.inventoryUnavailable : copy.publication.changed
          }</AlertTitle>
          {!busy ? <AlertDescription>
            {!publicationScopeChanged && (publication.phase === "receipt" ? <p>{copy.publication.retryHint}</p>
              : publication.phase === "changed" ? <p>{publication.current.inventoryBlocked ? mixedHomeInventoryCopy[locale]
                : copy.publication.current(copy.statusNames[publication.current.status])}</p> : <p>{copy.publication.readHint}</p>)}
            <div className="flex flex-wrap items-center gap-3">
              {!publicationScopeChanged && publication.phase !== "changed" ? <Button type="button" variant="outline" size="sm" onClick={() => void publish()}>
                {publication.phase === "receipt" ? copy.publication.retry : copy.publication.recheck}
              </Button> : null}
              <a href={rentalListingPath(publication.attempt.unitId, locale)} className="font-medium text-primary underline underline-offset-4">{copy.reload}</a>
            </div>
          </AlertDescription> : null}
        </Alert>
      ) : null}
      {message ? <Alert><AlertTitle>{copy.update}</AlertTitle><AlertDescription>{message}</AlertDescription></Alert> : null}
      {inventoryBlocked ? <p role="alert" className="text-sm">{mixedHomeInventoryCopy[locale]}</p> : null}

      {listing && !publication ? (
        <section className="rounded-xl border bg-card p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">{copy.shareStatus}</p>
              <p className="mt-1 text-lg font-semibold capitalize">
                {inventoryBlocked ? copy.inventoryUnavailable : copy.statusNames[listing.status]}
              </p>
              {!inventoryBlocked ? <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
                {copy.statusVisibility[listing.status === "published" && listing.visibility === "discoverable" ? "discoverable" : listing.status]}
              </p> : null}
            </div>
            {!inventoryBlocked ? <span className="w-fit rounded-full border px-3 py-1.5 text-xs font-semibold">
              {privateStatus ? copy.draftBadge : listing.visibility === "discoverable" ? copy.discovery.badge : copy.unlistedBadge}
            </span> : null}
          </div>
          {shareUrl ? (
            <div className="mt-5 flex flex-col gap-2 border-t pt-4 sm:flex-row">
              <Input aria-label={privateStatus ? copy.draftUrl : copy.shareableUrl} value={shareUrl} readOnly className="font-mono text-xs" />
              <Button type="button" variant="outline" disabled={interactionLocked} onClick={async () => {
                await navigator.clipboard.writeText(shareUrl); setMessage(copy.copied);
              }}><Copy aria-hidden="true" className="h-4 w-4" />{copy.copy}</Button>
              <Button type="button" variant="outline" disabled={busy || dirty || listing.status === "closed" || (uncertain !== null && uncertain !== "rotate")} onClick={rotateLink}>
                <RotateCcw aria-hidden="true" className="h-4 w-4" />{copy.replace}
              </Button>
            </div>
          ) : null}
          {/* While discovery is off for the pilot, only a listing already in discovery shows the control, so it can be removed. */}
          {listing.status === "published" && (RENTAL_DISCOVERY_ENABLED || listing.visibility === "discoverable")
            && (!inventoryBlocked || listing.visibility === "discoverable") ? (
            <div className="mt-4 flex flex-col gap-3 rounded-lg bg-muted/45 p-4 sm:flex-row sm:items-center sm:justify-between">
              {!inventoryBlocked ? <p className="max-w-xl text-sm leading-6 text-muted-foreground">
                {listing.visibility === "discoverable" ? copy.discovery.on : copy.discovery.off}
              </p> : null}
              <Button
                type="button"
                variant={listing.visibility === "discoverable" ? "outline" : "default"}
                disabled={disabled || busy || dirty || (uncertain !== null && uncertain !== "visibility")}
                onClick={() => changeVisibility(listing.visibility === "discoverable" ? "unlisted" : "discoverable")}
              >
                {listing.visibility === "discoverable"
                  ? <><EyeOff aria-hidden="true" className="h-4 w-4" />{copy.discovery.remove}</>
                  : <><Search aria-hidden="true" className="h-4 w-4" />{copy.discovery.add}</>}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-5">
        <div>
          <h2 className="text-xl font-semibold">{copy.descriptionHeading}</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {copy.privacyHint}
          </p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="listing-title">{copy.title}</Label>
            <Input id="listing-title" className="mt-2" value={form.title} maxLength={160} disabled={interactionLocked} {...fieldError("title")}
              onChange={(event) => edit("title", event.target.value)} />
          </div>
          <div>
            <Label htmlFor="listing-rent">{copy.rent(currencyCode)}</Label>
            <Input id="listing-rent" className="mt-2" inputMode="decimal" placeholder="1350.00" value={form.rentAmount} {...fieldError("rentAmount")}
              disabled={interactionLocked} onChange={(event) => edit("rentAmount", event.target.value)} />
          </div>
          <div>
            <Label htmlFor="listing-available">{copy.available}</Label>
            <Input id="listing-available" className="mt-2" type="date" value={form.availableOn} {...fieldError("availableOn")}
              disabled={interactionLocked} onChange={(event) => edit("availableOn", event.target.value)} />
          </div>
        </div>
        <div>
          <Label htmlFor="listing-summary">{copy.description}</Label>
          <Textarea id="listing-summary" className="mt-2 min-h-32" maxLength={3000} value={form.summary}
            disabled={interactionLocked} onChange={(event) => edit("summary", event.target.value)}
            placeholder={copy.descriptionPlaceholder} />
          <p className="mt-2 text-xs text-muted-foreground">{copy.descriptionLimit}</p>
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div><Label htmlFor="listing-lease-term">{copy.leaseTerm}</Label><Input id="listing-lease-term" className="mt-2"
            value={form.leaseTermText} maxLength={500} disabled={interactionLocked}
            onChange={(event) => edit("leaseTermText", event.target.value)} placeholder={copy.leasePlaceholder} /></div>
          <div><Label htmlFor="listing-pets">{copy.pets}</Label><Input id="listing-pets" className="mt-2"
            value={form.petsText} maxLength={500} disabled={interactionLocked}
            onChange={(event) => edit("petsText", event.target.value)} placeholder={copy.petsPlaceholder} /></div>
          <div><Label htmlFor="listing-utilities">{copy.utilities}</Label><Textarea id="listing-utilities" className="mt-2"
            value={form.utilitiesText} maxLength={1000} disabled={interactionLocked}
            onChange={(event) => edit("utilitiesText", event.target.value)} /></div>
          <div><Label htmlFor="listing-parking">{copy.parking}</Label><Textarea id="listing-parking" className="mt-2"
            value={form.parkingText} maxLength={1000} disabled={interactionLocked}
            onChange={(event) => edit("parkingText", event.target.value)} /></div>
        </div>
      </section>

      {canApply ? <section className="space-y-5 border-t pt-7" aria-labelledby="listing-requirements-heading">
        <div>
          <h2 id="listing-requirements-heading" className="text-xl font-semibold">{copy.requirements.heading}</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {copy.requirements.description}
          </p>
        </div>
        <div>
          <Label htmlFor="listing-criteria">{copy.requirements.criteria}</Label>
          <Textarea id="listing-criteria" className="mt-2 min-h-24" maxLength={LISTING_CRITERIA_MAX_LENGTH}
            value={form.criteriaText} disabled={interactionLocked}
            onChange={(event) => edit("criteriaText", event.target.value)} />
        </div>
        <fieldset className="space-y-1" disabled={interactionLocked}>
          <legend className="mb-1 text-sm font-semibold">{copy.requirements.evidence}</legend>
          {/* Credit information is no longer offered; a listing that already requires it can still clear it. */}
          {offeredEvidenceTypes(applicationEvidenceTypes, form.requiredDocumentTypes).map((type) => (
            <label key={type} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1 text-sm">
              <input type="checkbox" checked={form.requiredDocumentTypes.includes(type)}
                className="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
                onChange={(event) => edit("requiredDocumentTypes", event.target.checked
                  ? [...form.requiredDocumentTypes, type] : form.requiredDocumentTypes.filter((item) => item !== type))} />
              {copy.requirements.evidenceLabels[type]}
            </label>
          ))}
        </fieldset>
        <div>
          <Label htmlFor="listing-accepted-alternatives">{copy.requirements.alternatives}</Label>
          <Textarea id="listing-accepted-alternatives" className="mt-2 min-h-20" maxLength={LISTING_ALTERNATIVES_MAX_LENGTH}
            value={form.acceptedAlternatives} disabled={interactionLocked}
            onChange={(event) => edit("acceptedAlternatives", event.target.value)}
            placeholder={copy.requirements.alternativesPlaceholder} />
        </div>
        {applicationRequirements ? (
          <details className="rounded-xl border bg-muted/25 p-4">
            <summary className="cursor-pointer text-sm font-semibold">{copy.requirements.preview}</summary>
            <div className="mt-3"><ApplicationRequirements requirements={applicationRequirements} /></div>
          </details>
        ) : null}
      </section> : null}

      <section className="space-y-5 border-t pt-7">
        <div>
          <h2 className="text-xl font-semibold">{copy.photos}</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {copy.photoPrivacy}
          </p>
        </div>
        <div className="flex flex-col gap-3 rounded-xl border bg-muted/25 p-4 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <Label htmlFor="listing-photo-upload">{copy.addPhoto}</Label>
            <Input ref={fileRef} id="listing-photo-upload" type="file" accept="image/png,image/jpeg"
              className="mt-2" disabled={interactionLocked} />
          </div>
          <Button type="button" variant="outline" disabled={interactionLocked} onClick={uploadPhoto}>
            <ImagePlus aria-hidden="true" className="h-4 w-4" />{copy.upload}
          </Button>
        </div>
        {photos.length ? (
          <div className="divide-y rounded-xl border">
            {photos.map((photo) => {
              const clean = photo.status === "clean";
              return (
                <div key={photo.versionId} className="grid gap-3 p-4 sm:grid-cols-[auto_1fr]">
                  <input type="checkbox" aria-label={copy.selectPhoto(photo.originalFilename)} className="mt-1 h-4 w-4 accent-primary"
                    checked={selectedIds.has(photo.versionId)} disabled={interactionLocked || !clean}
                    onChange={() => togglePhoto(photo.versionId)} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-semibold">{photo.originalFilename}</p>
                      <span className="rounded-full border px-2 py-0.5 text-[11px] font-semibold capitalize">
                        {copy.photoStatus(photo.status)}
                      </span>
                    </div>
                    {selectedIds.has(photo.versionId) ? (
                      <div className="mt-3">
                        <Label htmlFor={`alt-${photo.versionId}`}>{copy.photoDescription}</Label>
                        <Input id={`alt-${photo.versionId}`} className="mt-2" maxLength={240}
                          value={altText[photo.versionId] ?? ""} disabled={interactionLocked}
                          onChange={(event) => {
                            if (publication || publicationInFlight.current) return;
                            operationRef.current = null;
                            setAltText((current) => ({ ...current, [photo.versionId]: event.target.value }));
                            setDirty(true);
                          }} placeholder={copy.photoPlaceholder} />
                      </div>
                    ) : !clean ? <p className="mt-2 text-xs text-muted-foreground">{copy.photoPending}</p> : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">{copy.noPhotos}</p>}
      </section>

      <section className="border-t pt-7">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-semibold">{copy.saveHeading}</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              {copy.saveHint}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={disabled || busy || Boolean(publication) || listing?.status === "closed" || (uncertain !== null && uncertain !== "save")} onClick={saveDraft}>
              {uncertain === "save" ? copy.retry : copy.save}
            </Button>
            {listing?.status === "published" ? (
              <Button type="button" variant="outline" disabled={disabled || busy || dirty || Boolean(publication) || (uncertain !== null && uncertain !== "status")} onClick={() => changeStatus("paused")}>
                <Pause aria-hidden="true" className="h-4 w-4" />{copy.pause}
              </Button>
            ) : listing && listing.status !== "closed" && !publication ? (
              <Button type="button" disabled={inventoryBlocked || interactionLocked || !actorId || !publishReady} onClick={() => void publish()}>
                <Send aria-hidden="true" className="h-4 w-4" />{copy.publish}
              </Button>
            ) : null}
            {listing && listing.status !== "closed" ? (
              <Button type="button" variant="outline" disabled={disabled || busy || dirty || Boolean(publication) || (uncertain !== null && uncertain !== "status")} onClick={() => changeStatus("closed")}>
                <XCircle aria-hidden="true" className="h-4 w-4" />{copy.close}
              </Button>
            ) : null}
          </div>
        </div>
        {listing && !publication && !dirty && selectedCleanCount < 1 && listing.status !== "closed" ? (
          <p className="mt-4 text-sm text-muted-foreground">{copy.cleanPhotoRequired}</p>
        ) : null}
        {listing?.status === "published" && shareUrl ? (
          <p className="mt-4 text-sm text-muted-foreground">
            <Link2 aria-hidden="true" className="mr-1 inline h-4 w-4" />
            {copy.shareNotice}
          </p>
        ) : null}
      </section>
    </div>
  );
}
