"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { LeaseSetupComplete } from "@/components/app/lease-setup-complete";
import { createClient } from "@/lib/supabase/client";
import { draftFromSignedLease, type SignedLease } from "@/lib/homeowner/signed-lease-draft";
import {
  emptyLeaseDraft, exactMoneyMinor, leaseActivationActorHeader, leaseActivationReceiptHeader,
  leaseActivationRejectionHeader, leaseActivationRevision, leaseDraftProblem,
  type ActivateLeaseSetup, type HomeownerLeaseDraft, type LeaseUploadReceipt,
} from "@/lib/validation/homeowner-lease";
import { leaseSetupStateSchema, leaseActivationResultSchema, leaseDocumentPageSchema, type LeaseSetupState } from "@/lib/homeowner/lease-state";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { rentalLeaseSetupPath } from "../../existing-renter-path";
import { leaseAgreementStatus, LEASE_SETUP_COPY, SPANISH_LEASE_ERRORS } from "./lease-setup-copy";

const API = "/api/v1/homeowner-lease-setups";
const AGREEMENT_TYPES = ["application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "image/png", "image/jpeg"];
class RequestFailure extends Error { constructor(message: string, public status: number) { super(message); } }
type ActivationOperation = {
  actorId: string;
  request: ActivateLeaseSetup;
  documentVersionId: string;
  firstChargeDueDate: string;
  openingBalanceMinor: number;
  currency: LeaseSetupState["currency"];
};
async function jsonRequest(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body: unknown = await response.json();
  if (!response.ok) throw new RequestFailure(typeof body === "object" && body && "error" in body ? String(body.error) : "The request could not be completed.", response.status);
  return body;
}
function setupError(caught: unknown, locale: AuthEntryLocale, fallback: string) {
  const message = typeof caught === "string" ? caught : caught instanceof Error ? caught.message : null;
  if (!message) return fallback;
  if (locale === "en-US") return message;
  return Object.hasOwn(SPANISH_LEASE_ERRORS, message) ? SPANISH_LEASE_ERRORS[message] : fallback;
}

export function LeaseSetupForm({ organizationId, unitId, actorId, initial, disabled, startAnother = false, applicationBound = false, applicationAgreementHref, locale = "en-US", signedLease }: {
  organizationId: string; unitId: string; actorId: string | null; initial: LeaseSetupState; disabled: boolean; startAnother?: boolean;
  applicationBound?: boolean; applicationAgreementHref?: string; locale?: AuthEntryLocale;
  /** A filed lease signed through Lease signing for this rental: a new setup starts from it, a saved one may switch to it. */
  signedLease?: SignedLease;
}) {
  const router = useRouter();
  const copy = LEASE_SETUP_COPY[locale];
  const startsFromSigned = Boolean(signedLease && !initial.draft);
  const [draft, setDraft] = useState<HomeownerLeaseDraft>(() => initial.draft ?? (signedLease
    ? draftFromSignedLease(emptyLeaseDraft(startAnother ? "future" : "existing"), signedLease, initial.documents, locale)
    : emptyLeaseDraft(startAnother ? "future" : "existing")));
  const [usingSigned, setUsingSigned] = useState(startsFromSigned);
  const [server, setServer] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(startsFromSigned);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [documentQuery, setDocumentQuery] = useState("");
  const [documentPage, setDocumentPage] = useState<{ query: string; result: z.infer<typeof leaseDocumentPageSchema> } | null>(null);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [documentError, setDocumentError] = useState<string | null>(null);
  const [chosenDocument, setChosenDocument] = useState<LeaseSetupState["documents"][number] | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [openingConfirmed, setOpeningConfirmed] = useState(false);
  const [agreementConfirmed, setAgreementConfirmed] = useState(false);
  const [uncertain, setUncertain] = useState<"save" | ActivationOperation | null>(null);
  const saveOperation = useRef<{ setupId: string | null; expectedRevision: number; draft: HomeownerLeaseDraft; key: string } | null>(null);
  const activationAttempts = useRef(0);
  const busyRef = useRef(false);
  const revisionRef = useRef(initial.revision);
  const setupIdRef = useRef(initial.setupId);
  const fileRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const query = new URLSearchParams({ organizationId, unitId });
  if (server.setupId) query.set("setupId", server.setupId);
  else if (startAnother) query.set("new", "1");
  const savedUrl = `${API}?${query}`;
  const selected = server.documents.find((doc) => doc.versionId === draft.documentVersionId)
    ?? documentPage?.result.items.find((doc) => doc.versionId === draft.documentVersionId)
    ?? (chosenDocument?.versionId === draft.documentVersionId ? chosenDocument : undefined);
  const selectedAvailable = Boolean(selected);
  const shownDocuments = documentPage?.result.items ?? server.documents;
  const choices = selected && !shownDocuments.some((doc) => doc.versionId === selected.versionId)
    ? [selected, ...shownDocuments] : shownDocuments;
  const locked = disabled || busy || uncertain !== null;
  const pendingActivation = uncertain === "save" ? null : uncertain;
  const activationScopeChanged = pendingActivation !== null && (pendingActivation.actorId !== actorId ||
    pendingActivation.request.organizationId !== organizationId || pendingActivation.request.unitId !== unitId ||
    pendingActivation.request.setupId !== server.setupId);
  function edit(patch: Partial<HomeownerLeaseDraft>) {
    setDraft(current => ({ ...current, ...patch })); setDirty(true); setReviewing(false);
    setOpeningConfirmed(false); setAgreementConfirmed(false); setError(null); setMessage(null);
  }
  async function findDocuments(query: string, afterId: string | null = null) {
    if (disabled || documentBusy || busyRef.current) return;
    setDocumentBusy(true);
    setDocumentError(null);
    try {
      const result = leaseDocumentPageSchema.parse(await jsonRequest(`${API}/documents`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, unitId, setupId: setupIdRef.current, query, afterId }),
      }));
      setDocumentPage({ query, result });
    } catch (caught) {
      setDocumentError(setupError(caught, locale, copy.agreementsUnavailable));
    } finally {
      setDocumentBusy(false);
    }
  }
  async function loadSaved() {
    if (disabled || busyRef.current || pendingActivation) return;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const next = leaseSetupStateSchema.parse(await jsonRequest(savedUrl));
      revisionRef.current = next.revision;
      setupIdRef.current = next.setupId;
      setServer(next); setDraft(next.draft ?? emptyLeaseDraft(startAnother ? "future" : "existing")); setDirty(false); setUncertain(null);
      setDocumentPage(null); setDocumentError(null); setChosenDocument(null);
      saveOperation.current = null; setReviewing(false); setOpeningConfirmed(false); setAgreementConfirmed(false);
      setMessage(copy.loaded);
    } catch (caught) { setError(setupError(caught, locale, copy.savedSetupUnavailable)); }
    finally { busyRef.current = false; setBusy(false); }
  }
  // Calls are serialized by the outer operation. Keep the exact uncertain payload/key for retries.
  async function persist(next: HomeownerLeaseDraft): Promise<boolean> {
    saveOperation.current ??= { setupId: setupIdRef.current, expectedRevision: revisionRef.current, draft: next, key: crypto.randomUUID() };
    const operation = saveOperation.current;
    try {
      const saved = leaseSetupStateSchema.parse(await jsonRequest(API, { method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": operation.key },
        body: JSON.stringify({ organizationId, unitId, setupId: operation.setupId, expectedRevision: operation.expectedRevision, draft: operation.draft }),
      }));
      revisionRef.current = saved.revision;
      setupIdRef.current = saved.setupId;
      setServer(saved); setDraft(saved.draft ?? operation.draft); setDirty(false); setUncertain(null);
      saveOperation.current = null; setMessage(copy.draftSaved);
      return true;
    } catch (caught) {
      const definite = caught instanceof RequestFailure && caught.status < 500;
      if (definite) { saveOperation.current = null; setUncertain(null); } else setUncertain("save");
      setError(setupError(caught, locale, definite ? copy.saveFailed : copy.retrySaveError));
      return false;
    }
  }
  async function save(review = false) {
    if (disabled || busyRef.current || pendingActivation) return;
    if (review) {
      const problem = leaseDraftProblem(draft, server.localDate);
      if (problem || selected?.status !== "clean") {
        setError(problem ? setupError(problem, locale, copy.checkDraft) : copy.waitScan);
        return;
      }
    }
    busyRef.current = true; setBusy(true); setError(null);
    const okay = await persist(draft);
    if (okay) { setReviewing(review); setOpeningConfirmed(false); setAgreementConfirmed(false); }
    busyRef.current = false; setBusy(false);
  }
  async function activate() {
    const setupId = setupIdRef.current;
    if (!setupId || !actorId || disabled || busyRef.current || dirty || !reviewing || !openingConfirmed || !agreementConfirmed ||
      uncertain === "save" || activationScopeChanged) return;
    const openingBalanceMinor = exactMoneyMinor(draft.openingBalance);
    if (openingBalanceMinor === null) return;
    const operation = pendingActivation ?? ({
      actorId,
      request: { organizationId, unitId, setupId, expectedRevision: revisionRef.current, openingConfirmed: true, agreementConfirmed: true },
      documentVersionId: draft.documentVersionId, firstChargeDueDate: draft.firstChargeDueDate, openingBalanceMinor, currency: server.currency,
    } satisfies ActivationOperation);
    activationAttempts.current += 1;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const response = await fetch(`${API}/activate`, { method: "POST", cache: "no-store",
        headers: { "content-type": "application/json", [leaseActivationActorHeader]: operation.actorId },
        body: JSON.stringify(operation.request),
      });
      const body: unknown = await response.json();
      if (!pendingActivation && response.status >= 400 && response.status < 500 &&
        response.headers.get(leaseActivationRejectionHeader) === "true") {
        setReviewing(false); setOpeningConfirmed(false); setAgreementConfirmed(false);
        setError(setupError(z.object({ error: z.string() }).safeParse(body).data?.error, locale, copy.activationFailed));
        return;
      }
      const receipt = leaseActivationResultSchema.safeParse(body);
      if (response.status !== 201 || response.headers.get(leaseActivationReceiptHeader) !== leaseActivationRevision(operation.request) ||
        !receipt.success || receipt.data.documentVersionId !== operation.documentVersionId ||
        receipt.data.firstChargeDueDate !== operation.firstChargeDueDate ||
        receipt.data.openingBalanceMinor !== operation.openingBalanceMinor || receipt.data.currency !== operation.currency) {
        throw new Error(copy.retryActivationError);
      }
      const result = receipt.data;
      setServer(current => ({ ...current, result, status: "activated", possessionStatus: result.possessionStatus })); setUncertain(null);
      router.replace(rentalLeaseSetupPath(operation.request.unitId, locale, { setupId: operation.request.setupId }));
    } catch {
      setUncertain(operation);
      setError(copy.retryActivationError);
    } finally { busyRef.current = false; setBusy(false); }
  }
  async function finishReceipt(receipt: LeaseUploadReceipt, base: HomeownerLeaseDraft) {
    const finalized = z.object({ documentId: z.uuid(), versionId: z.uuid() }).parse(await jsonRequest("/api/v1/documents/finalize", {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": receipt.finalizeKey },
      body: JSON.stringify({ grantId: receipt.grantId, sha256Hex: receipt.checksum }),
    }));
    if (await persist({ ...base, documentVersionId: finalized.versionId, upload: null })) {
      setMessage(copy.agreementReceived);
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  async function uploadAgreement() {
    const file = fileRef.current?.files?.[0];
    if (disabled || busyRef.current || uncertain || !file) return;
    if (!AGREEMENT_TYPES.includes(file.type) || file.size === 0 || file.size > 25 * 1024 * 1024) {
      setError(copy.uploadType); return;
    }
    busyRef.current = true; setBusy(true); setError(null); setReviewing(false);
    try {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const checksum = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const grant = z.object({ grantId: z.uuid(), uploadUrl: z.url(), storagePath: z.string().min(1) }).parse(await jsonRequest("/api/v1/documents/upload-grants", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ organizationId, parent: { type: "unit", id: unitId }, documentType: "signed_lease",
          title: `Signed agreement — ${file.name}`.slice(0, 200), originalFilename: file.name, mimeType: file.type, sizeBytes: file.size }),
      }));
      const receipt = { grantId: grant.grantId, checksum, filename: file.name, finalizeKey: crypto.randomUUID() };
      const next = { ...draft, upload: receipt };
      // Persist only receipt metadata before transferring bytes. Never persist a signed URL/token.
      if (!await persist(next)) return;
      const token = new URL(grant.uploadUrl).searchParams.get("token");
      if (!token) throw new Error("The private upload could not be prepared.");
      const uploaded = await createClient().storage.from("private-documents").uploadToSignedUrl(grant.storagePath, token, file, { contentType: file.type });
      if (uploaded.error) throw uploaded.error;
      await finishReceipt(receipt, next);
    } catch (caught) {
      setError(setupError(caught, locale, copy.uploadUnconfirmed));
    } finally { busyRef.current = false; setBusy(false); }
  }
  async function resumeUpload() {
    if (disabled || busyRef.current || uncertain || !draft.upload) return;
    busyRef.current = true; setBusy(true); setError(null);
    try { await finishReceipt(draft.upload, draft); }
    catch (caught) { setError(setupError(caught, locale, copy.uploadUnavailable)); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function checkScan() {
    if (disabled || busyRef.current || pendingActivation) return;
    const attempt = activationAttempts.current;
    const setupId = server.setupId;
    try {
      const next = leaseSetupStateSchema.parse(await jsonRequest(savedUrl));
      if (attempt !== activationAttempts.current) return;
      const result = setupId && setupId === next.setupId && next.status === "activated" ? next.result : null;
      setServer(current => ({ ...current, documents: next.documents, localDate: next.localDate,
        ...(result ? { result, status: next.status, possessionStatus: next.possessionStatus } : {}) }));
    } catch {
      if (attempt === activationAttempts.current) setMessage(copy.scanTryAgain);
    }
  }
  useEffect(() => {
    if (disabled || !draft.documentVersionId || !selectedAvailable || selected?.status === "clean" || selected?.status === "rejected" || selected?.scanState === "dead_letter") return;
    let stopped = false; let attempts = 0;
    const timer = setInterval(async () => {
      if (++attempts > 60) { clearInterval(timer); return; }
      try {
        const next = leaseSetupStateSchema.parse(await jsonRequest(savedUrl));
        if (!stopped) setServer(current => ({ ...current, documents: next.documents, localDate: next.localDate }));
      } catch { /* The manual status button stays available; never replace edited fields. */ }
    }, 5000);
    return () => { stopped = true; clearInterval(timer); };
  }, [disabled, draft.documentVersionId, selectedAvailable, selected?.status, selected?.scanState, savedUrl]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    if (locale === "es-MX" && error) errorRef.current?.focus();
  }, [error, locale]);
  function textField(label: string, key: "householdName" | "startDate" | "endDate" | "rentAmount" | "openingBalance" | "firstChargeDueDate", type = "text") {
    return <div className="space-y-2"><Label htmlFor={`lease-${key}`}>{label}</Label><Input id={`lease-${key}`} type={type}
      value={draft[key]} inputMode={key === "rentAmount" || key === "openingBalance" ? "decimal" : undefined}
      onChange={event => edit({ [key]: event.target.value })} /></div>;
  }
  if (server.result) return <LeaseSetupComplete result={server.result} possessionStatus={server.possessionStatus} organizationId={organizationId} unitId={unitId} applicationBound={applicationBound} locale={locale} />;
  return <div lang={locale} className="space-y-6">
    <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
      <p className="flex-1 text-sm">{dirty ? copy.unsaved : server.revision ? copy.saved : copy.resume}</p>
      <Button type="button" variant="outline" disabled={disabled || busy || pendingActivation !== null} onClick={() => void save()}>{uncertain === "save" ? copy.retrySave : copy.save}</Button>
      <Button type="button" variant="ghost" disabled={disabled || busy || pendingActivation !== null} onClick={() => void loadSaved()}>{copy.load}</Button>
    </div>
    <p className="text-xs text-muted-foreground">{copy.replaceEdits}</p>
    {error && <p ref={errorRef} tabIndex={-1} role="alert" className="break-words rounded-xl border border-destructive/40 p-4 text-sm text-destructive">{error}</p>}
    {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
    {uncertain === "save" && <p className="rounded-xl border p-4 text-sm">{copy.uncertainSave}</p>}
    {pendingActivation && <div className="space-y-2 rounded-xl border p-4 text-sm">
      <p>{activationScopeChanged ? copy.activationActorUnavailable : copy.uncertainActivation}</p>
      {!activationScopeChanged && <a className="font-medium text-primary underline underline-offset-4" target="_blank" rel="noopener noreferrer"
        href={rentalLeaseSetupPath(pendingActivation.request.unitId, locale, { setupId: pendingActivation.request.setupId })}>{copy.checkActivation}</a>}
    </div>}
    <form onSubmit={event => { event.preventDefault(); void save(true); }} className="space-y-6">
      <fieldset disabled={locked} className="space-y-6">
        <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6"><h2 className="text-xl font-semibold">{copy.renters}</h2>
          {textField(copy.household, "householdName")}
          <p className="text-xs text-muted-foreground">{copy.householdHelp}</p>
          {signedLease && usingSigned ? <p role="note" className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">{copy.signedFilled}</p> : null}
          {signedLease && !usingSigned ? <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
            <p className="flex-1">{copy.signedSaved}</p>
            <Button type="button" variant="outline" onClick={() => {
              const next = draftFromSignedLease(draft, signedLease, server.documents, locale);
              edit({ householdName: next.householdName, members: next.members, documentVersionId: next.documentVersionId, upload: next.upload });
              setUsingSigned(true);
            }}>{copy.useSigned}</Button>
          </div> : null}
          {draft.members.map((member, index) => <div key={index} className="space-y-4 border-t pt-5">
            <div className="flex items-center justify-between gap-3"><h3 className="font-semibold">{copy.renter(index + 1)}</h3>
              {draft.members.length > 1 && <Button type="button" variant="ghost" onClick={() => {
                const remaining = draft.members.filter((_, i) => i !== index);
                if (member.primaryContact) remaining[0] = { ...remaining[0], primaryContact: true };
                edit({ members: remaining });
              }}>{copy.removeRenter(index + 1)}</Button>}</div>
            <div className="grid gap-4 sm:grid-cols-2">{(["firstName", "lastName", "email", "phoneE164"] as const).map((key) =>
              <div key={key} className="space-y-2"><Label htmlFor={`renter-${index}-${key}`}>{copy.memberField(copy.memberFields[key], index + 1)}</Label>
                <Input id={`renter-${index}-${key}`} type={key === "email" ? "email" : "text"} value={member[key]}
                  onChange={event => edit({ members: draft.members.map((m, i) => i === index ? { ...m, [key]: event.target.value } : m) })} /></div>)}</div>
            <div className="flex flex-wrap gap-4 text-sm"><label className="flex min-h-11 items-center gap-2"><input type="radio" name="primary-renter" checked={member.primaryContact}
              onChange={() => edit({ members: draft.members.map((m, i) => ({ ...m, primaryContact: i === index })) })} />{copy.primaryContact}</label>
              <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={member.financiallyResponsible}
                onChange={event => edit({ members: draft.members.map((m, i) => i === index ? { ...m, financiallyResponsible: event.target.checked } : m) })} />{copy.financiallyResponsible}</label></div>
          </div>)}
          <Button type="button" variant="outline" disabled={draft.members.length >= 12} onClick={() => edit({ members: [...draft.members,
            { firstName: "", lastName: "", email: "", phoneE164: "", primaryContact: false, financiallyResponsible: false }] })}>{copy.addRenter}</Button>
        </section>
        <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6"><h2 className="text-xl font-semibold">{copy.agreement}</h2>
          {applicationBound ? <div className="space-y-2">
            <p className="text-sm leading-6 text-muted-foreground">{applicationAgreementHref
              ? "Save the lease terms, send the agreement for signature, and file the completed agreement here."
              : "Save the lease terms for a workspace owner to take over and approve."}</p>
            {applicationAgreementHref ? (dirty || locked ? <Button type="button" variant="outline" disabled>Open agreement signing</Button>
              : <Button asChild variant="outline"><Link href={applicationAgreementHref}>Open agreement signing</Link></Button>) : null}
          </div> : <>
          <p lang="en" className="text-sm leading-6 text-muted-foreground">Use the agreement already signed by the required parties. Crecy records your supplied agreement; it does not generate or certify its legal terms.</p>
          <div className="space-y-2"><Label htmlFor="lease-agreement-file">{copy.uploadField}</Label>
            <Input id="lease-agreement-file" type="file" ref={fileRef} accept={AGREEMENT_TYPES.join(",")} />
            <p className="text-xs text-muted-foreground">{copy.uploadHelp}</p></div>
          <Button type="button" variant="outline" onClick={() => void uploadAgreement()}>{copy.upload}</Button>
          {draft.upload && <div className="space-y-3 rounded-lg border p-4"><p className="break-words text-sm">{copy.pendingUpload}: {draft.upload.filename}</p>
            <Button type="button" variant="outline" onClick={() => void resumeUpload()}>{copy.finishUpload}</Button>
            <p className="text-xs text-muted-foreground">{copy.pendingHelp}</p></div>}
          <div className="space-y-2">
            <Label htmlFor="lease-document-search">{copy.findAgreement}</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input id="lease-document-search" className="min-w-0 flex-1" type="search" value={documentQuery} maxLength={100}
                onChange={(event) => setDocumentQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") { event.preventDefault(); void findDocuments(documentQuery); }
                }} />
              <Button type="button" variant="outline" disabled={documentBusy} onClick={() => void findDocuments(documentQuery)}>
                {documentBusy ? copy.searching : copy.search}
              </Button>
            </div>
            {documentError ? <p role="alert" className="text-sm text-destructive">{documentError}</p> : null}
            {documentPage ? <div className="flex flex-wrap items-center gap-2">
              <p role="status" className="text-sm text-muted-foreground">{copy.matches(documentPage.result.total)}</p>
              <Button type="button" size="sm" variant="ghost" disabled={documentBusy}
                onClick={() => { setDocumentPage(null); setDocumentQuery(""); }}>{copy.recentAgreements}</Button>
              {documentPage.result.nextId ? (
                <Button type="button" size="sm" variant="outline" disabled={documentBusy}
                  onClick={() => void findDocuments(documentPage.query, documentPage.result.nextId)}>{copy.nextAgreements}</Button>
              ) : null}
            </div> : null}
          </div></>}
          <div className="space-y-2"><Label htmlFor="lease-selected-agreement">{applicationBound ? "Filed signed agreement" : copy.selectAgreement}</Label>
            <NativeSelect id="lease-selected-agreement" value={selected ? draft.documentVersionId : ""}
              onChange={(event) => {
                const documentVersionId = event.target.value;
                setChosenDocument(choices.find((doc) => doc.versionId === documentVersionId) ?? null);
                edit({ documentVersionId, upload: null });
              }}>
              <option value="">{copy.chooseAgreement}</option>{choices.map(doc => <option key={doc.versionId} value={doc.versionId}>
                {doc.filename} — {leaseAgreementStatus(doc.status, doc.scanState, locale)}
              </option>)}
            </NativeSelect></div>
          {draft.documentVersionId && <div className="space-y-2" aria-live="polite"><p className="text-sm">{!selected ? copy.scanUnavailable : selected.status === "clean" ? copy.scanClean : selected.status === "rejected" ? copy.scanRejected : selected.scanState === "dead_letter" ? copy.scanFailed : copy.scanPending}</p>
            <Button type="button" variant="ghost" onClick={() => void checkScan()}>{copy.checkScan}</Button></div>}
        </section>
        <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6"><h2 className="text-xl font-semibold">{copy.datesAndRent}</h2>
          <div className="space-y-2"><Label htmlFor="lease-occupancy">{copy.started}</Label>
            <NativeSelect id="lease-occupancy" value={draft.occupancy} onChange={event => edit({ occupancy: event.target.value as HomeownerLeaseDraft["occupancy"] })}>
              <option value="existing">{copy.startedYes}</option><option value="future">{copy.startedNo}</option></NativeSelect></div>
          <div className="grid gap-4 sm:grid-cols-2">{textField(copy.startDate, "startDate", "date")}{textField(copy.endDate, "endDate", "date")}
            {textField(copy.rentAmount(server.currency), "rentAmount")}
            <div className="space-y-2"><Label htmlFor="lease-frequency">{copy.rentFrequency}</Label><NativeSelect id="lease-frequency" value={draft.rentFrequency} onChange={event => edit({ rentFrequency: event.target.value as HomeownerLeaseDraft["rentFrequency"] })}>
              {Object.entries(copy.frequency).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</NativeSelect></div>
          </div>
        </section>
        <section className="space-y-5 rounded-xl border bg-card p-5 sm:p-6"><h2 className="text-xl font-semibold">{copy.opening}</h2>
          <p lang="en" className="text-sm leading-6 text-muted-foreground">Do not create old rent charges for amounts already paid elsewhere. Choose the first charge Crecy should manage, then record any earlier outstanding balance or credit separately.</p>
          <div className="grid gap-4 sm:grid-cols-2">{textField(copy.firstCharge, "firstChargeDueDate", "date")}{textField(copy.openingBalance(server.currency), "openingBalance")}</div>
          <p lang="en" className="text-xs leading-6 text-muted-foreground">First charge: today or later in the property’s local time, within the lease. Opening balance: 0 when nothing is owed; positive for money owed; negative for a renter credit. This does not collect a deposit or charge a card.</p>
        </section>
      </fieldset>
      <Button type="submit" className="w-full" disabled={locked}>{busy ? copy.saving : copy.saveReview}</Button>
    </form>
    {reviewing && <section className="space-y-5 rounded-xl border border-primary/30 bg-card p-5 sm:p-6" aria-label={copy.review}>
      <h2 className="text-xl font-semibold">{copy.reviewHeading}</h2>
      <dl className="grid gap-4 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">{copy.reviewHousehold}</dt><dd className="mt-1 break-words font-medium">{draft.householdName}</dd></div>
        <div><dt className="text-muted-foreground">{copy.reviewAgreement}</dt><dd className="mt-1 break-words font-medium">{selected?.filename}</dd></div>
        <div><dt className="text-muted-foreground">{copy.reviewDates}</dt><dd className="mt-1 font-medium">{copy.reviewTerm(draft.startDate, draft.endDate)}</dd></div>
        <div><dt className="text-muted-foreground">{copy.reviewRent}</dt><dd className="mt-1 font-medium">{server.currency} {draft.rentAmount} · {locale === "es-MX" ? copy.frequency[draft.rentFrequency] : draft.rentFrequency}</dd></div>
        <div><dt className="text-muted-foreground">{copy.reviewFirstCharge}</dt><dd className="mt-1 font-medium">{draft.firstChargeDueDate}</dd></div>
        <div><dt className="text-muted-foreground">{copy.reviewOpening}</dt><dd className="mt-1 font-medium">{server.currency} {draft.openingBalance}</dd></div></dl>
      <label lang="en" className="flex min-h-11 items-start gap-3 text-sm leading-6"><input className="mt-1.5" type="checkbox" checked={agreementConfirmed} disabled={locked}
        onChange={event => setAgreementConfirmed(event.target.checked)} />The required parties have signed this agreement, and the entered terms match it.</label>
      <label lang="en" className="flex min-h-11 items-start gap-3 text-sm leading-6"><input className="mt-1.5" type="checkbox" checked={openingConfirmed} disabled={locked}
        onChange={event => setOpeningConfirmed(event.target.checked)} />I have checked the opening balance and first charge date, excluding amounts already paid.</label>
      <Button type="button" className="w-full" disabled={disabled || !actorId || busy || !openingConfirmed || !agreementConfirmed || uncertain === "save" || activationScopeChanged}
        onClick={() => void activate()}>{pendingActivation ? copy.retryActivation : copy.activate}</Button>
    </section>}
  </div>;
}
