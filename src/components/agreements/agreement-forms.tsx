"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState, type ActionState } from "@/lib/actions/state";
import { closeAgreementAction, issueApplicationAgreementAction, resendAgreementInvitationAction, signAgreementAction,
  type AgreementSignatureResult } from "@/lib/agreements/actions";
import { fileAgreementAction } from "@/lib/agreements/filing-actions";
import type {
  AgreementSummary, AgreementSurface, ApplicationSigningSetup, getRentalApplicationAgreementSources,
} from "@/lib/data/rental-agreements";
import type { EsignConsentSummary } from "@/lib/data/signatures";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { LegalText } from "@/components/legal/legal-text";
import { participantAgreementPath } from "@/lib/auth/participant-agreement-path";
import { AgreementIssueFeedback, useAgreementIssue } from "./agreement-issue-recovery";
import { PARTICIPANT_AGREEMENT_COPY, SPANISH_SIGNATURE_FEEDBACK } from "./participant-agreement-copy";
import { documentUploadHref } from "@/lib/documents/upload-link";

export function ActionMessage({ state, lang }: { state: ActionState; lang?: AuthEntryLocale }) {
  if (!state.message) return null;
  return <p lang={lang} role={state.status === "error" ? "alert" : "status"} className={state.status === "error" ? "text-sm text-destructive" : "text-sm"}>{state.message}</p>;
}

export function AgreementInvitationResendForm({ agreementId, organizationId, operationId, signer }: {
  agreementId: string;
  organizationId: string;
  operationId: string;
  signer?: { slotId: string; email: string };
}) {
  const [state, action, busy] = useActionState(resendAgreementInvitationAction, initialActionState);
  return <form action={action} className="space-y-3 border-t pt-3">
    <input type="hidden" name="agreementId" value={agreementId} />
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="operationId" value={operationId} />
    {signer && <input type="hidden" name="slotId" value={signer.slotId} />}
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name="confirmed" className="mt-1 h-4 w-4 shrink-0 accent-primary" required />
      <span>Send a fresh link to {signer?.email ?? "the verified application email"}. The previous invitation link will stop working.</span>
    </label>
    <Button type="submit" variant="outline" aria-label={signer ? `Resend signing invitation to ${signer.email}` : undefined} disabled={busy}>
      {busy ? "Queuing invitation…" : "Resend signing invitation"}
    </Button>
    <ActionMessage state={state} />
  </form>;
}

export function AgreementIssueTerms({ application = false, authorityKey, signingWindow }: {
  application?: boolean;
  authorityKey?: string;
  signingWindow?: { days: string; changeDays: (days: string) => void };
}) {
  return <>
    <div className="grid w-40 gap-2">
      <Label htmlFor="agreement-valid-days">Days to sign</Label>
      <Input id="agreement-valid-days" name="validDays" type="number" min={1} max={30} required
        defaultValue={signingWindow ? undefined : 14} value={signingWindow?.days}
        onChange={signingWindow ? (event) => signingWindow.changeDays(event.target.value) : undefined} />
    </div>
    {application && <p className="text-sm text-muted-foreground">The request expires by the lease start date.</p>}
    <label key={authorityKey} className="flex items-start gap-2 text-sm">
      <input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="authority" required />
      <span>I have authority to sign for this rental, and this PDF is for the renters listed above.</span>
    </label>
  </>;
}

type ApplicationIssueOptions = NonNullable<Awaited<ReturnType<typeof getRentalApplicationAgreementSources>>>;

export function AgreementIssueForm({ options, organizationId, actorId, agreementId, application, returnTo = "/app/agreements" }: {
  options: ApplicationIssueOptions; organizationId: string; actorId: string; agreementId: string;
  application: ApplicationSigningSetup; returnTo?: string;
}) {
  const issuance = useAgreementIssue(agreementId, issueApplicationAgreementAction);
  const pathname = usePathname();
  const [versionId, setVersionId] = useState("");
  const [validDays, setValidDays] = useState("14");
  const unit = options.units.find((candidate) => candidate.id === application.unitId);
  const versions = unit ? options.documents.filter((document) => document.propertyId === unit.propertyId && (!document.unitId || document.unitId === unit.id)) : [];
  const selected = versions.find((document) => document.id === versionId);
  const reviewKey = [organizationId, application.applicationId, application.setupId, application.applicationVersion,
    application.setupRevision, selected?.id ?? ""].join("/");
  if (versionId && !selected) setVersionId("");

  if (!issuance.locked && (!options.units.length || !versions.length)) {
    return <p className="text-sm text-muted-foreground">Upload a{" "}
      <Link className="font-medium underline" href={documentUploadHref("rental_agreement_source", { propertyId: unit?.propertyId, returnTo: pathname })}>rental agreement PDF</Link>
      {" "}for its property or unit. It will appear here once it passes the scan.</p>;
  }

  if (!issuance.locked && !options.mfaVerified) {
    return <Button asChild variant="outline"><Link href={`/settings/security/mfa?returnTo=${encodeURIComponent(returnTo)}`}>Verify with MFA to issue an agreement</Link></Button>;
  }

  return <form onSubmit={issuance.onSubmit} method="post" className="grid gap-4">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="expectedActorId" value={actorId} />
    <input type="hidden" name="agreementId" value={agreementId} />
    <input type="hidden" name="applicationId" value={application.applicationId} />
    <input type="hidden" name="setupId" value={application.setupId} />
    <input type="hidden" name="applicationVersion" value={application.applicationVersion} />
    <input type="hidden" name="setupRevision" value={application.setupRevision} />
    <div className="grid gap-2">
      <p className="font-medium">{unit?.property} · {unit?.code}</p>
      <p className="break-words text-sm text-muted-foreground">{application.name} · {application.email}</p>
      {(application.requiredRenterEmails?.length ?? 0) > 1 ? <div className="text-sm">
        <p className="font-medium">Required renter signatures</p>
        <ul className="mt-1 space-y-1 break-words text-muted-foreground">
          {application.requiredRenterEmails?.map((email, index) => <li key={index}>{email || "Email required"}</li>)}
        </ul>
        <p className="mt-2 text-muted-foreground">Each renter reviews and signs separately using the email listed for them.</p>
      </div> : null}
    </div>
    <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
      <h2 className="font-medium">Lease terms to approve</h2>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">Lease dates</dt><dd>{application.terms.startDate || "Choose a start date"} · {application.terms.endDate || "No end date entered"}</dd></div>
        <div><dt className="text-muted-foreground">Rent</dt><dd>{application.terms.rentAmount || "Enter rent"} {application.terms.currency} · {application.terms.rentFrequency}</dd></div>
        <div><dt className="text-muted-foreground">First charge</dt><dd>{application.terms.firstChargeDueDate || "Choose a first charge date"}</dd></div>
        <div><dt className="text-muted-foreground">Opening balance</dt><dd>{application.terms.openingBalance || "Enter a balance"} {application.terms.currency}</dd></div>
      </dl>
      {!issuance.locked ? <Link className="inline-block text-sm underline"
        href={`/app/rentals/${application.unitId}/setup?setupId=${application.setupId}`}>Edit lease terms</Link> : null}
    </div>
    <fieldset className="grid min-w-0 gap-4" disabled={issuance.locked}>
      <div className="grid gap-2">
        <Label htmlFor="agreement-version">Agreement PDF version</Label>
        <NativeSelect id="agreement-version" name="versionId" value={selected?.id ?? ""}
          onChange={(event) => setVersionId(event.target.value)} required disabled={!versions.length}>
          <option value="">{application.unitId && !versions.length ? "No eligible PDFs for this rental" : "Choose the exact version"}</option>
          {versions.map((version) => <option key={version.id} value={version.id}>{version.title} · v{version.version} · {version.filename}</option>)}
        </NativeSelect>
        {selected?.documentId ? (
          <a className="w-fit text-sm font-medium underline" target="_blank" rel="noreferrer"
            href={`/api/v1/documents/${selected.documentId}/download?versionId=${selected.id}`}>
            Download selected PDF
          </a>
        ) : null}
      </div>
      <AgreementIssueTerms application authorityKey={reviewKey} signingWindow={{ days: validDays, changeDays: setValidDays }} />
      <label key={reviewKey} className="flex min-h-11 items-start gap-3 text-sm">
        <input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="termsConfirmed" required />
        <span>The lease terms above match this PDF. I approve sending it to the named renters for signature.</span>
      </label>
      <Button className="w-fit" type="submit" disabled={!selected}>
        {issuance.pending ? "Saving signing request…" : "Send agreement for signature"}
      </Button>
    </fieldset>
    <AgreementIssueFeedback {...issuance} />
  </form>;
}

type SignatureFeedback = Exclude<AgreementSignatureResult, { status: "uncertain" }>
  | { status: "uncertain"; form: FormData; message?: string };

export function AgreementSignatureForm({ agreement, consent, surface, organizationId, actorId, locale = "en-US" }: {
  agreement: AgreementSummary;
  consent: EsignConsentSummary;
  surface: AgreementSurface;
  organizationId: string | null;
  actorId: string;
  locale?: AuthEntryLocale;
}) {
  const router = useRouter();
  const [nativeResult, action, nativePending] = useActionState(signAgreementAction, null);
  const [clientResult, setResult] = useState<SignatureFeedback | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const state = clientResult ?? nativeResult;
  const retryForm = clientResult?.status === "uncertain" ? clientResult.form : null;
  const pending = submitting || nativePending;
  const locked = pending || state?.status === "uncertain" || state?.status === "success";
  const spanish = surface === "participant" && locale === "es-MX";
  const copy = PARTICIPANT_AGREEMENT_COPY[spanish ? "es-MX" : "en-US"];
  const readback = surface === "participant" ? participantAgreementPath(locale, agreement.agreementId) : `/app/agreements/${agreement.agreementId}`;
  const message = state && "message" in state ? state.message : undefined;
  const localized = spanish && message ? SPANISH_SIGNATURE_FEEDBACK.get(message) : undefined;

  useEffect(() => {
    if (state?.status === "uncertain" && !pending) retryButton.current?.focus();
  }, [state, pending]);

  async function submit(form: FormData, retry: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    let result: AgreementSignatureResult | undefined;
    try {
      result = await signAgreementAction(null, form);
    } catch {
      // A missing transport response cannot confirm whether the signature was stored.
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
    if (result?.status === "success" && result.agreementId === agreement.agreementId
      && result.sourceVersionId === agreement.sourceVersionId && result.actorId === actorId) {
      setResult(result);
      router.refresh();
    } else if (result?.status === "error") {
      setResult(retry ? { status: "uncertain", form, message: result.message } : result);
    } else {
      setResult({ status: "uncertain", form });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current) return;
    void submit(new FormData(event.currentTarget), false);
  }

  return <form lang={spanish ? "es-MX" : undefined} action={action} onSubmit={onSubmit} className="grid gap-4">
    <input type="hidden" name="surface" value={surface} />
    <input type="hidden" name="organizationId" value={organizationId ?? ""} />
    <input type="hidden" name="expectedActorId" value={actorId} />
    <input type="hidden" name="agreementId" value={agreement.agreementId} />
    <input type="hidden" name="versionId" value={agreement.sourceVersionId} />
    <input type="hidden" name="sha256" value={agreement.sourceSha256} />
    <input type="hidden" name="consentVersion" value={consent.version} />
    {spanish ? <p className="text-sm text-muted-foreground">
      El aviso de firma electrónica y las tres confirmaciones se muestran en inglés.
    </p> : null}
    <div lang="en-US" className="rounded-lg border bg-muted/30 p-4">
      <h3 className="font-medium">{consent.title}</h3>
      <LegalText body={consent.body} className="mt-2 max-h-80 overflow-y-auto pr-2 text-muted-foreground" />
    </div>
    <fieldset disabled={locked} className="grid min-w-0 gap-4">
      <div className="grid gap-2">
        <Label htmlFor="agreement-signer-name">{copy.name}</Label>
        <Input name="signerName" id="agreement-signer-name" autoComplete="name" minLength={2} maxLength={160} required />
      </div>
      <label lang="en-US" className="flex items-start gap-2 text-sm">
        <input className="mt-1 h-4 w-4 shrink-0 accent-primary" name="reviewed" type="checkbox" required />
        <span>I have read this version of the agreement PDF.</span>
      </label>
      <label lang="en-US" className="flex items-start gap-2 text-sm">
        <input className="mt-1 h-4 w-4 shrink-0 accent-primary" name="consented" type="checkbox" required />
        <span>I consent to the use of electronic records and signatures under the disclosure above.</span>
      </label>
      <label lang="en-US" className="flex items-start gap-2 text-sm">
        <input className="mt-1 h-4 w-4 shrink-0 accent-primary" name="intent" type="checkbox" required />
        <span>I have read and agree to this document, and I intend my electronic signature to bind me to it.</span>
      </label>
      <Button className="w-fit" type="submit">{pending ? copy.saving : copy.sign}</Button>
    </fieldset>
    {state && state.status !== "uncertain" ? <ActionMessage state={localized ? { ...state, message: localized } : state}
      lang={localized ? "es-MX" : "en-US"} /> : null}
    {state?.status === "uncertain" ? <div className="grid gap-3 rounded-lg border p-4 text-sm">
      <div role="alert" className="space-y-1">
        <p className="font-medium">{copy.signatureUnconfirmed}</p>
        {message ? <p lang={localized ? "es-MX" : "en-US"}>{localized ?? message}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {retryForm ? <Button ref={retryButton} type="button" variant="outline" disabled={pending}
          onClick={() => void submit(retryForm, true)}>{pending ? copy.saving : copy.signatureRetry}</Button> : null}
        <Button asChild variant="ghost"><Link href={readback} prefetch={false} target="_blank" rel="noreferrer">{copy.signatureReadback}</Link></Button>
      </div>
    </div> : null}
  </form>;
}

export function AgreementCloseForm({ agreementId, organizationId, actionKind }: {
  agreementId: string;
  organizationId: string | null;
  actionKind: "void" | "declined";
}) {
  const [state, action, pending] = useActionState(closeAgreementAction, initialActionState);
  const label = actionKind === "void" ? "Void signing request" : "Decline to sign";
  return <details className="rounded-xl border p-4">
    <summary className="cursor-pointer font-medium">{label}</summary>
    <form action={action} className="mt-4 space-y-4">
      <input type="hidden" name="agreementId" value={agreementId} />
      <input type="hidden" name="organizationId" value={organizationId ?? ""} />
      <input type="hidden" name="closeAction" value={actionKind} />
      <label className="flex items-start gap-2 text-sm">
        <input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="confirmed" required />
        <span>I understand this ends the signing request for everyone.</span>
      </label>
      <ActionMessage state={state} />
      <Button variant="destructive" type="submit" disabled={pending}>{pending ? "Closing request…" : label}</Button>
    </form>
  </details>;
}

export function AgreementFilingForm({ agreementId, organizationId }: { agreementId: string; organizationId: string }) {
  const [state, action, pending] = useActionState(fileAgreementAction, initialActionState);
  return <form action={action} className="space-y-4">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="agreementId" value={agreementId} />
    <label className="flex items-start gap-2 text-sm">
      <input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="confirmFiling" required />
      <span>File this exact PDF and signature record for this rental. I will review the household and tenancy terms before activation.</span>
    </label>
    <ActionMessage state={state} />
    <Button variant="outline" type="submit" disabled={pending}>{pending ? "Filing…" : "File for tenancy setup"}</Button>
  </form>;
}
