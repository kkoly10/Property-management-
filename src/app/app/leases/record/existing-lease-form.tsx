"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { z } from "zod";
import { CheckCircle2, FileCheck2, History, LoaderCircle, Mail, Plus, Trash2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { activateExistingLeaseSchema, readExistingLeaseActivationReceipt, type ExistingLeaseActivationReceipt } from "@/lib/validation/leasing";
import { LeaseSourcePicker, requestLeaseSourcePage, useLeaseSource } from "./lease-source-picker";
import { leaseSourceRequest, resolveLeaseSources, type LeaseSourcePages, type LeaseSourceRequest, type LeaseSources, type ReadLeaseSourcePage } from "./lease-source-state";
import { unitLabel } from "@/lib/format/home-label";

const memberDraft = z.object({
  id: z.string(), firstName: z.string(), lastName: z.string(), email: z.string(), phoneE164: z.string(),
  primaryContact: z.boolean(), financiallyResponsible: z.boolean(),
});
const leaseDraft = z.object({
  propertyId: z.uuid(), unitId: z.string(), signedDocumentVersionId: z.string().default(""),
  householdName: z.string(), members: z.array(memberDraft).min(1).max(12),
  source: z.enum(["operator_supplied", "imported"]), externalReference: z.string(), startDate: z.string(), endDate: z.string(),
  rentAmount: z.string(), rentFrequency: z.enum(["weekly", "biweekly", "monthly", "quarterly", "semiannual", "annual", "custom"]),
  openingBalance: z.string(), firstChargeDueDate: z.string(),
});
type MemberDraft = z.infer<typeof memberDraft>;
type LeaseDraft = z.infer<typeof leaseDraft>;
type ActivationAttempt = { key: string; body: string; versionId: string };
const activationError = z.object({ error: z.string().min(1) });

const emptyMember = (id: string): MemberDraft => ({ id, firstName: "", lastName: "", email: "", phoneE164: "", primaryContact: false, financiallyResponsible: false });

export type SignedRenter = { name: string; email: string };

/** Starts the household from the renters who signed: each one responsible for rent, the first as primary
 * contact. A signed name splits at its last space; a one-word name leaves the last name for the operator. */
export function householdFromSignedRenters(renters: SignedRenter[]): Pick<LeaseDraft, "householdName" | "members"> {
  const members = renters.slice(0, 12).map((renter, index): MemberDraft => {
    const words = renter.name.trim().split(/\s+/);
    const lastName = words.length > 1 ? words.pop()! : "";
    return { ...emptyMember(`signed-${index}`), firstName: words.join(" ").slice(0, 100), lastName: lastName.slice(0, 100),
      email: renter.email, primaryContact: index === 0, financiallyResponsible: true };
  });
  const lastNames = new Set(members.map((member) => member.lastName));
  const householdName = lastNames.size === 1 && members[0]?.lastName
    ? `${members[0].lastName} household` : renters.map((renter) => renter.name.trim()).join(" & ");
  return { householdName: householdName.slice(0, 160), members };
}

function moneyToMinor(value: string) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || !Number.isSafeInteger(Math.round(amount * 100))) return null;
  return Math.round(amount * 100);
}

function updateSourceUrl(sources: LeaseSources) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries({ propertyId: sources.propertyId, unitId: sources.unitId, versionId: sources.signedDocumentVersionId })) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  window.history.replaceState(null, "", url);
}

export function ExistingLeaseForm({ organizationId, actorId, initial, requested, preview, signedRenters }: {
  organizationId: string | null;
  actorId: string | null;
  initial: Awaited<ReturnType<typeof resolveLeaseSources>>;
  requested: LeaseSourceRequest;
  preview?: { units: LeaseSourcePages["units"]; documents: Record<string, LeaseSourcePages["documents"]> };
  signedRenters?: SignedRenter[];
}) {
  const properties = useLeaseSource<"properties">(initial.pages.properties);
  const units = useLeaseSource<"units">(initial.pages.units);
  const documents = useLeaseSource<"documents">(initial.pages.documents);
  const [draft, setDraft] = useState<LeaseDraft>({
    ...initial.sources,
    ...(signedRenters?.length ? householdFromSignedRenters(signedRenters)
      : { householdName: "", members: [{ ...emptyMember("primary"), primaryContact: true, financiallyResponsible: true }] }),
    source: "operator_supplied", externalReference: "", startDate: "", endDate: "", rentAmount: "", rentFrequency: "monthly",
    openingBalance: "0.00", firstChargeDueDate: "",
  });
  const [pending, setPending] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [sourceIssue, setSourceIssue] = useState(initial.issue);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExistingLeaseActivationReceipt | null>(null);
  // The receipt carries only ids; keep the words the operator chose so the confirmation can name the home.
  const [resultHome, setResultHome] = useState<{ household: string; property: string | null; unit: string | null } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<{ attempt: ActivationAttempt; rejection?: string } | null>(null);
  const inFlight = useRef(false);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const restoration = useRef<AbortController | null>(null);
  const dirty = useRef(false);
  const draftKey = organizationId && actorId ? `crecy:existing-lease-draft:${organizationId}:${actorId}` : null;

  const selectedProperty = !properties.failed ? properties.options.find((property) => property.id === draft.propertyId) : null;
  const selectedUnit = selectedProperty && !units.failed ? units.options.find((unit) => unit.id === draft.unitId && unit.propertyId === selectedProperty.id) : null;
  const selectedDocument = selectedUnit && !documents.failed ? documents.options.find((document) => document.versionId === draft.signedDocumentVersionId
    && document.propertyId === selectedUnit.propertyId && (!document.unitId || document.unitId === selectedUnit.id)) : null;
  const sourceLoading = properties.loading || units.loading || documents.loading;
  const exactSources = Boolean(selectedProperty && selectedUnit && selectedDocument);
  const saveableHome = Boolean(selectedProperty && (!draft.unitId || selectedUnit));
  const unavailableSource = sourceIssue ?? (!sourceLoading && (
    draft.propertyId && !selectedProperty ? "The selected property is unavailable. Choose a property to continue."
      : draft.unitId && !selectedUnit ? "The selected unit is unavailable. Choose a unit to continue."
      : draft.signedDocumentVersionId && !selectedDocument ? "The selected signed PDF version is unavailable. Choose the current scanned version."
      : null
  ));

  useEffect(() => {
    if (!draftKey || !dirty.current || result || !saveableHome) return;
    try { localStorage.setItem(draftKey, JSON.stringify(draft)); } catch { /* Keep the in-memory draft when storage is unavailable. */ }
  }, [draft, draftKey, result, saveableHome]);
  useEffect(() => () => restoration.current?.abort(), []);
  useEffect(() => {
    if (unconfirmed && !pending) confirmButton.current?.focus();
  }, [unconfirmed, pending]);

  function update(patch: Partial<LeaseDraft>) {
    dirty.current = true;
    setReviewing(false); setResult(null); setError(null); setDraft((current) => ({ ...current, ...patch }));
  }

  function selectSources(patch: Partial<LeaseSources>) {
    setSourceIssue(null);
    update(patch);
    updateSourceUrl({ ...draft, ...patch });
  }

  function changeProperty(propertyId: string) {
    units.replace(null);
    documents.replace(null);
    selectSources({ propertyId, unitId: "", signedDocumentVersionId: "" });
    if (organizationId) void units.load(organizationId, { kind: "units", propertyId });
    else units.replace(preview?.units ?? null);
  }

  function changeUnit(unitId: string) {
    documents.replace(null);
    selectSources({ unitId, signedDocumentVersionId: "" });
    if (organizationId) void documents.load(organizationId, { kind: "documents", propertyId: draft.propertyId, unitId });
    else documents.replace(preview?.documents[unitId] ?? null);
  }
  function updateMember(index: number, patch: Partial<MemberDraft>) {
    dirty.current = true;
    setReviewing(false);
    setDraft((current) => ({ ...current, members: current.members.map((member, memberIndex) => memberIndex === index ? { ...member, ...patch } : member) }));
  }
  function makePrimary(index: number) {
    dirty.current = true;
    setReviewing(false);
    setDraft((current) => ({ ...current, members: current.members.map((member, memberIndex) => ({ ...member, primaryContact: memberIndex === index })) }));
  }

  async function resumeSavedDraft() {
    if (!draftKey || !organizationId || !actorId || restoring) return;
    const controller = new AbortController();
    restoration.current = controller;
    setRestoring(true);
    setError(null);
    try {
      const saved = localStorage.getItem(draftKey);
      if (!saved) { setError("No saved lease draft is available in this browser."); return; }
      const parsed = leaseDraft.parse(JSON.parse(saved));
      if ((requested.propertyId && requested.propertyId !== parsed.propertyId)
        || (requested.unitId && requested.unitId !== parsed.unitId)
        || (requested.versionId && requested.versionId !== parsed.signedDocumentVersionId)) {
        setError("The saved draft belongs to a different lease selection. Open the lease wizard without a preselected home or PDF to review it.");
        return;
      }
      const target = leaseSourceRequest({
        propertyId: parsed.propertyId, unitId: parsed.unitId || undefined, versionId: parsed.signedDocumentVersionId || undefined,
      });
      const read: ReadLeaseSourcePage = (input) => requestLeaseSourcePage(organizationId, input, controller.signal, actorId);
      const restored = await resolveLeaseSources(await read({ kind: "properties", selectedId: parsed.propertyId }), target, read);
      if (controller.signal.aborted) return;
      if (!restored.sources.propertyId || !restored.pages.units || restored.pages.units.scopeUnavailable
        || (parsed.unitId && (!restored.sources.unitId || !restored.pages.documents))) {
        setError("The saved draft's home is unavailable. Choose a property and unit to start a new draft.");
        return;
      }
      properties.replace(restored.pages.properties);
      units.replace(restored.pages.units);
      documents.replace(restored.pages.documents);
      setDraft({ ...parsed, ...restored.sources });
      updateSourceUrl(restored.sources);
      setSourceIssue(restored.issue);
      setReviewing(false);
      dirty.current = false;
    } catch {
      if (!controller.signal.aborted) setError("The saved draft could not be restored. Try again.");
    } finally {
      if (!controller.signal.aborted) setRestoring(false);
    }
  }

  async function sendActivation(attempt: ActivationAttempt, confirming = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/tenancies/activate-existing-lease", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": attempt.key }, body: attempt.body,
      });
      const body: unknown = await response.json();
      const receipt = response.status === 201 ? readExistingLeaseActivationReceipt(body, attempt.versionId) : null;
      if (receipt) {
        setResult(receipt);
        setResultHome({ household: draft.householdName.trim(), property: selectedProperty?.name ?? null, unit: selectedUnit?.unitCode ?? null });
        setUnconfirmed(null);
        if (draftKey) {
          try { localStorage.removeItem(draftKey); } catch { /* The activation receipt has already committed. */ }
        }
        return;
      }
      const rejection = activationError.safeParse(body);
      if (response.status >= 400 && response.status < 500 && rejection.success) {
        if (confirming) setUnconfirmed({ attempt, rejection: rejection.data.error });
        else setError(rejection.data.error);
        return;
      }
      setUnconfirmed({ attempt });
    } catch {
      setUnconfirmed({ attempt });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organizationId || !actorId || !selectedProperty || !selectedUnit || sourceLoading || restoring || pending || unconfirmed) return;
    if (!selectedDocument) {
      setReviewing(false);
      setError("Choose the current scanned signed lease version.");
      return;
    }
    const rentAmountMinor = moneyToMinor(draft.rentAmount);
    const openingBalanceMinor = moneyToMinor(draft.openingBalance || "0");
    if (rentAmountMinor === null || rentAmountMinor < 0 || openingBalanceMinor === null) {
      setError("Enter valid rent and opening-balance amounts with no more than two decimal places."); return;
    }
    if (!reviewing) { setReviewing(true); return; }
    const request = activateExistingLeaseSchema.safeParse({
      organizationId: selectedProperty.organizationId, expectedActorId: actorId, propertyId: selectedProperty.id, unitId: selectedUnit.id,
      household: {
        displayName: draft.householdName,
        members: draft.members.map((member) => ({
          firstName: member.firstName, lastName: member.lastName, email: member.email || undefined, phoneE164: member.phoneE164 || undefined,
          primaryContact: member.primaryContact, financiallyResponsible: member.financiallyResponsible,
        })),
      },
      lease: {
        source: draft.source, externalReference: draft.externalReference || undefined, startDate: draft.startDate, endDate: draft.endDate || undefined,
        rentAmountMinor, currencyCode: selectedProperty.currencyCode, rentFrequency: draft.rentFrequency,
        signedDocumentId: selectedDocument.id, signedDocumentVersionId: selectedDocument.versionId,
      },
      openingBalanceMinor, firstChargeDueDate: draft.firstChargeDueDate || undefined,
    });
    if (!request.success) {
      setError(request.error.issues[0]?.message ?? "Check the lease and household details.");
      return;
    }
    void sendActivation({ key: crypto.randomUUID(), body: JSON.stringify(request.data), versionId: selectedDocument.versionId });
  }

  if (result) return (
    <Card className="border-[#abefc6] bg-[#f6fef9]">
      <CardHeader>
        <span className="mb-2 flex h-11 w-11 items-center justify-center rounded-full bg-[#dcfae6] text-success"><CheckCircle2 className="h-6 w-6" /></span>
        <CardTitle>{result.possessionStatus === "scheduled" ? "Tenancy scheduled" : "Tenancy activated"}</CardTitle>
        <CardDescription>The lease, the household and the rent schedule are saved. No payment was taken.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {resultHome ? <div className="rounded-lg border bg-white p-4">
          <p className="break-words font-semibold">{resultHome.household}</p>
          <p className="mt-1 break-words text-sm text-muted-foreground">{[resultHome.property, resultHome.unit ? unitLabel(resultHome.unit) : null].filter(Boolean).join(" · ")}</p>
        </div> : null}
        <div>
          <p className="text-sm font-medium">Next, invite the residents</p>
          <p className="mt-1 text-sm text-muted-foreground">They get an email to set up their resident account, where they can see the lease, pay rent and ask for repairs.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button asChild><Link href={`/app/residents?tenancy=${result.tenancyId}`}><Mail aria-hidden="true" className="h-4 w-4" />Invite residents</Link></Button>
          <Button variant="outline" asChild><Link href={`/app/tenancies/${result.tenancyId}/move-in`}>Record move-in</Link></Button>
          <Button variant="outline" onClick={() => { updateSourceUrl({ propertyId: "", unitId: "", signedDocumentVersionId: "" }); window.location.reload(); }}>Record another lease</Button>
        </div>
      </CardContent>
    </Card>
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {unconfirmed ? <Alert variant="destructive">
        <AlertTitle>Activation could not be confirmed</AlertTitle>
        <AlertDescription>
          <p>Confirm the original activation before editing the lease.</p>
          {unconfirmed.rejection ? <div><p>The latest confirmation attempt was declined.</p><p>{unconfirmed.rejection}</p></div> : null}
          <Button ref={confirmButton} type="button" variant="outline" disabled={pending} onClick={() => void sendActivation(unconfirmed.attempt, true)}>
            {pending ? "Confirming activation…" : "Confirm activation"}
          </Button>
        </AlertDescription>
      </Alert> : null}
      {organizationId && !actorId && <p role="alert" className="text-sm text-destructive">Reload the lease wizard to confirm your signed-in account.</p>}
      <fieldset disabled={pending || restoring || Boolean(unconfirmed) || Boolean(organizationId && !actorId)} className="min-w-0 space-y-6">
      {draftKey ? <div className="flex justify-end"><Button type="button" size="sm" variant="outline" disabled={sourceLoading}
        onClick={resumeSavedDraft}><History className="h-4 w-4" />{restoring ? "Restoring draft…" : "Resume saved draft"}</Button></div> : null}
      {unavailableSource ? <Alert><AlertTitle>Lease selection needs attention</AlertTitle><AlertDescription>{unavailableSource}</AlertDescription></Alert> : null}
      <Card><CardHeader><p className="font-mono text-xs font-semibold text-primary">01 · Home</p><CardTitle>Property and unit</CardTitle><CardDescription>The property book fixes the lease currency. An occupied unit cannot be activated twice.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-2">
        <LeaseSourcePicker id="lease-property" label="Property" placeholder="Select property" source={properties} value={draft.propertyId}
          itemLabel={(property) => property.name} onSelect={changeProperty} onBrowse={organizationId ? (query, afterId) => {
            setReviewing(false);
            void properties.load(organizationId, { kind: "properties", query, afterId, selectedId: draft.propertyId || undefined });
          } : undefined} />
        <LeaseSourcePicker key={draft.propertyId} id="lease-unit" label="Unit" placeholder="Select unit" source={units} value={selectedProperty ? draft.unitId : ""}
          itemLabel={(unit) => unitLabel(unit.unitCode)} onSelect={changeUnit} awaiting={selectedProperty ? undefined : "Choose a property to see its units."}
          onBrowse={organizationId && selectedProperty ? (query, afterId) => {
            setReviewing(false);
            void units.load(organizationId, { kind: "units", propertyId: selectedProperty.id, query, afterId, selectedId: draft.unitId || undefined });
          } : undefined} />
      </CardContent></Card>

      <Card><CardHeader><div className="flex items-start justify-between gap-4"><div><p className="font-mono text-xs font-semibold text-primary">02 · Household</p><CardTitle className="mt-2">Resident household</CardTitle><CardDescription>Exactly one member must be the primary contact.</CardDescription></div><Button type="button" size="sm" variant="outline" disabled={pending || draft.members.length >= 12} onClick={() => update({ members: [...draft.members, emptyMember(crypto.randomUUID())] })}><Plus className="h-4 w-4" />Add member</Button></div></CardHeader><CardContent className="space-y-5">
        <div className="space-y-2"><Label htmlFor="household-name">Household display name</Label><Input id="household-name" required maxLength={160} value={draft.householdName} onChange={(event) => update({ householdName: event.target.value })} placeholder="Rivera household" /></div>
        {signedRenters?.length ? <p role="note" className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
          Filled in from the signed agreement. Keep each renter&apos;s email as they signed it: the renters responsible for rent must be exactly the renters who signed.
        </p> : null}
        {draft.members.map((member, index) => <div key={member.id} className="rounded-xl border bg-muted/20 p-4"><div className="mb-4 flex items-center justify-between"><p className="font-semibold">Member {index + 1}</p>{draft.members.length > 1 ? <Button type="button" size="icon" variant="ghost" aria-label={`Remove member ${index + 1}`} onClick={() => update({ members: draft.members.filter((candidate) => candidate.id !== member.id).map((item, memberIndex) => ({ ...item, primaryContact: item.primaryContact || (memberIndex === 0 && !draft.members.some((candidate) => candidate.id !== member.id && candidate.primaryContact)) })) })}><Trash2 className="h-4 w-4" /></Button> : null}</div><div className="grid gap-4 md:grid-cols-2"><div className="space-y-2"><Label htmlFor={`first-${member.id}`}>First name</Label><Input id={`first-${member.id}`} required value={member.firstName} onChange={(event) => updateMember(index, { firstName: event.target.value })} /></div><div className="space-y-2"><Label htmlFor={`last-${member.id}`}>Last name</Label><Input id={`last-${member.id}`} required value={member.lastName} onChange={(event) => updateMember(index, { lastName: event.target.value })} /></div><div className="space-y-2"><Label htmlFor={`email-${member.id}`}>Email</Label><Input id={`email-${member.id}`} type="email" value={member.email} onChange={(event) => updateMember(index, { email: event.target.value })} /></div><div className="space-y-2"><Label htmlFor={`phone-${member.id}`}>Phone (E.164)</Label><Input id={`phone-${member.id}`} placeholder="+12025550110" value={member.phoneE164} onChange={(event) => updateMember(index, { phoneE164: event.target.value })} /></div></div><div className="mt-4 flex flex-wrap gap-5 text-sm"><label className="flex items-center gap-2"><input type="radio" name="primary-contact" checked={member.primaryContact} onChange={() => makePrimary(index)} />Primary contact</label><label className="flex items-center gap-2"><input type="checkbox" checked={member.financiallyResponsible} onChange={(event) => updateMember(index, { financiallyResponsible: event.target.checked })} />Financially responsible</label></div></div>)}
      </CardContent></Card>

      <Card><CardHeader><p className="font-mono text-xs font-semibold text-primary">03 · Lease</p><CardTitle>Dates, rent, and signed document</CardTitle><CardDescription>Crecy records and operationalizes the operator-supplied agreement; it does not certify legal sufficiency.</CardDescription></CardHeader><CardContent className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2"><Label htmlFor="lease-source">Source</Label><NativeSelect id="lease-source" value={draft.source} onChange={(event) => update({ source: event.target.value as LeaseDraft["source"] })}><option value="operator_supplied">Operator supplied</option><option value="imported">Imported</option></NativeSelect></div><div className="space-y-2"><Label htmlFor="external-reference">External reference</Label><Input id="external-reference" maxLength={120} value={draft.externalReference} onChange={(event) => update({ externalReference: event.target.value })} /></div>
        <div className="space-y-2"><Label htmlFor="start-date">Start date</Label><Input id="start-date" type="date" required value={draft.startDate} onChange={(event) => update({ startDate: event.target.value })} /></div><div className="space-y-2"><Label htmlFor="end-date">End date</Label><Input id="end-date" type="date" value={draft.endDate} onChange={(event) => update({ endDate: event.target.value })} /></div>
        <div className="space-y-2"><Label htmlFor="rent-amount">Rent amount ({selectedProperty?.currencyCode ?? "currency"})</Label><Input id="rent-amount" inputMode="decimal" required placeholder="1850.00" value={draft.rentAmount} onChange={(event) => update({ rentAmount: event.target.value })} /></div><div className="space-y-2"><Label htmlFor="rent-frequency">Frequency</Label><NativeSelect id="rent-frequency" value={draft.rentFrequency} onChange={(event) => update({ rentFrequency: event.target.value as LeaseDraft["rentFrequency"] })}><option value="weekly">Weekly</option><option value="biweekly">Every two weeks</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="semiannual">Twice yearly</option><option value="annual">Annual</option><option value="custom">Custom</option></NativeSelect></div>
        <div className="space-y-2 md:col-span-2">
          <LeaseSourcePicker key={`${draft.propertyId}/${draft.unitId}`} id="signed-document" label="Scanned signed lease version"
            placeholder="Select PDF version" source={documents} value={selectedUnit ? draft.signedDocumentVersionId : ""}
            itemLabel={(document) => `${document.title} · v${document.versionNumber} · ${document.filename}`}
            awaiting={selectedUnit ? undefined : "Choose a unit to see its scanned PDFs."}
            description="The current PDF appears here after it passes scanning."
            onSelect={(signedDocumentVersionId) => selectSources({ signedDocumentVersionId })}
            onBrowse={organizationId && selectedUnit ? (query, afterId) => {
              setReviewing(false);
              void documents.load(organizationId, { kind: "documents", propertyId: selectedUnit.propertyId, unitId: selectedUnit.id,
                query, afterId, selectedId: draft.signedDocumentVersionId || undefined });
            } : undefined} />
          {selectedDocument ? <a className="inline-block text-sm font-medium underline"
            href={`/api/v1/documents/${selectedDocument.id}/download?versionId=${selectedDocument.versionId}`}>
            Download selected PDF
          </a> : <p className="text-sm text-muted-foreground">
            No signed PDF yet? <Link className="font-medium text-foreground underline" href="/app/documents" target="_blank" rel="noopener">Upload it in Documents</Link> (opens
            a new tab, so this form keeps what you entered). Once it passes scanning, choose the unit again to see it here.
          </p>}
        </div>
      </CardContent></Card>

      <Card><CardHeader><p className="font-mono text-xs font-semibold text-primary">04 · Activate</p><CardTitle>Opening position and review</CardTitle><CardDescription>A nonzero opening balance requires finance permission and posts a balanced journal.</CardDescription></CardHeader><CardContent className="space-y-5"><div className="grid gap-4 md:grid-cols-2"><div className="space-y-2"><Label htmlFor="opening-balance">Opening balance ({selectedProperty?.currencyCode ?? "currency"})</Label><Input id="opening-balance" inputMode="decimal" value={draft.openingBalance} onChange={(event) => update({ openingBalance: event.target.value })} /><p className="text-xs text-muted-foreground">Positive means owed; negative means resident credit.</p></div><div className="space-y-2"><Label htmlFor="first-charge">First recurring charge date</Label><Input id="first-charge" type="date" value={draft.firstChargeDueDate} onChange={(event) => update({ firstChargeDueDate: event.target.value })} /></div></div>{reviewing ? <div className="rounded-xl border border-primary/20 bg-secondary/40 p-5"><p className="font-mono text-xs font-semibold uppercase tracking-wide text-primary">Final review</p><dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">Home</dt><dd className="mt-1 font-medium">{selectedProperty?.name} · Unit {selectedUnit?.unitCode}</dd></div><div><dt className="text-muted-foreground">Household</dt><dd className="mt-1 font-medium">{draft.householdName} · {draft.members.length} member{draft.members.length === 1 ? "" : "s"}</dd></div><div><dt className="text-muted-foreground">Lease</dt><dd className="mt-1 font-medium">{draft.startDate} → {draft.endDate || "ongoing"}</dd></div><div><dt className="text-muted-foreground">Rent</dt><dd className="mt-1 font-mono font-semibold">{selectedProperty?.currencyCode} {draft.rentAmount} · {draft.rentFrequency}</dd></div><div><dt className="text-muted-foreground">Opening balance</dt><dd className="mt-1 font-mono font-semibold">{draft.openingBalance.trim() && Number(draft.openingBalance) !== 0 ? `${selectedProperty?.currencyCode} ${draft.openingBalance}` : "None"}</dd></div><div><dt className="text-muted-foreground">First recurring charge</dt><dd className="mt-1 font-medium">{draft.firstChargeDueDate || "Not set"}</dd></div><div><dt className="text-muted-foreground">Signed PDF</dt><dd className="mt-1 break-words font-medium">{selectedDocument?.title} · v{selectedDocument?.versionNumber} · {selectedDocument?.filename}</dd></div></dl><p className="mt-4 text-xs leading-5 text-muted-foreground">Confirm the operator-supplied terms and signed document are correct. Activation cannot silently overwrite an existing tenancy.</p></div> : null}<Alert variant="info"><FileCheck2 className="h-5 w-5" /><AlertTitle>Atomic activation</AlertTitle><AlertDescription>Household, lease, tenancy, schedule, signed-document link, and any opening journal either all commit or all roll back.</AlertDescription></Alert>{error ? <Alert variant="destructive"><AlertTitle>Activation stopped</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}<Button type="submit" size="lg" className="w-full" disabled={!organizationId || sourceLoading || !exactSources}>{pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}{pending ? "Activating…" : reviewing ? "Confirm and activate tenancy" : "Review tenancy"}</Button></CardContent></Card>
      </fieldset>
    </form>
  );
}
