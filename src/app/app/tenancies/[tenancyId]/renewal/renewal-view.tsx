"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  readRenewalCommandReceipt, renewalExpectedActorHeader, renewalOperationReceiptHeader, renewalRejectionHeader,
  type RenewalCommand, type TenancyRenewal,
} from "@/lib/validation/tenancy-renewal";

type RenewalAttempt = {
  command: RenewalCommand;
  actorId: string;
  tenancyId: string;
  startOn: string;
  endOn: string;
  amountMinor?: string;
};
const unconfirmed = "The result could not be confirmed. Retry the same request.";

function formatRent(minor: string, currency: TenancyRenewal["currency"]) {
  const amount = BigInt(minor);
  const scale = BigInt(100);
  return new Intl.NumberFormat("en-US", { style: "currency", currency })
    .formatToParts(amount / scale)
    .map((part) => part.type === "fraction" ? (amount % scale).toString().padStart(2, "0") : part.value)
    .join("");
}

function signedRentInMinorUnits(value: string) {
  if (!/^\d{1,14}(?:\.\d{1,2})?$/.test(value)) return null;
  const [major, fraction = ""] = value.split(".");
  const minor = BigInt(major) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
  return minor > 0 && minor <= Number.MAX_SAFE_INTEGER ? Number(minor) : null;
}

function readRenewalInput(fields: FormData, changeRent: boolean) {
  return { endOn: String(fields.get("endOn") ?? ""), signedRent: changeRent ? String(fields.get("signedRent") ?? "") : null };
}

function signedRentTiming({ tenancyStatus, localToday }: TenancyRenewal, effectiveOn: string) {
  if (tenancyStatus === "closed") return "This tenancy is closed. The scheduled rent change cannot be applied.";
  if (tenancyStatus !== "active") return "The tenancy status changed. The scheduled rent change requires an active tenancy.";
  if (localToday < effectiveOn) return `Apply the recorded rent change on ${effectiveOn} in the property's local time.`;
  if (localToday > effectiveOn) return `The property's effective date of ${effectiveOn} has passed. The scheduled rent change cannot be applied.`;
  return "The reviewed effective date is today in the property's local time.";
}

export function RenewalView({ record, organizationId, actorId }: {
  record: TenancyRenewal;
  organizationId: string;
  actorId: string | null;
}) {
  const router = useRouter();
  const inFlight = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState<RenewalAttempt | null>(null);
  const [retryNeedsMfa, setRetryNeedsMfa] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(false);
  const [change, setChange] = useState<{ id: string; state: string } | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [changeRent, setChangeRent] = useState(false);
  const [documentVersionId, setDocumentVersionId] = useState("");
  const [reviewedTerms, setReviewedTerms] = useState<({ scope: string } & ReturnType<typeof readRenewalInput>) | null>(null);
  const [ineligibleVersions, setIneligibleVersions] = useState<string[]>([]);
  const [unavailableRenewalId, setUnavailableRenewalId] = useState<string | null>(null);
  const waiting = change && !record.renewals.some((renewal) => renewal.id === change.id && renewal.state === change.state);
  const locked = busy || !!pending || reload || !!waiting;
  const scheduled = record.renewals.find((renewal) => renewal.state === "scheduled");
  const canApply = scheduled && record.tenancyStatus === "active" && record.localToday >= scheduled.startOn
    && record.localToday <= scheduled.endOn && (!scheduled.firstChargeOn || record.localToday <= scheduled.firstChargeOn)
    && (!scheduled.amendedRent || record.localToday === scheduled.startOn);
  const signedChangeBlocked = scheduled?.amendedRent && (record.tenancyStatus !== "active" || record.localToday > scheduled.startOn);
  const rent = formatRent(record.rentMinor, record.currency);
  const documents = record.documents.filter((document) => !ineligibleVersions.includes(document.id));
  const selectedDocument = documents.find((document) => document.id === documentVersionId);
  const reviewScope = JSON.stringify({
    organizationId, tenancyId: record.tenancyId, priorLeaseId: record.currentLeaseId,
    priorStart: record.currentStart, priorEnd: record.currentEnd, startOn: record.renewalStart,
    firstChargeOn: record.firstContinuingChargeOn, versionId: selectedDocument?.id,
    rent: record.rentMinor, currency: record.currency, cadence: record.cadence, changeRent,
    revision: record.rentChange?.revision, mfaVerified: record.rentChange?.mfaVerified,
  });
  const confirmed = reviewedTerms?.scope === reviewScope;
  const canSchedule = !!actorId && record.canManage && !scheduled && record.canSchedule;
  if (reviewedTerms && (!confirmed || !canSchedule)) setReviewedTerms(null);
  const renewalPath = `/app/tenancies/${record.tenancyId}/renewal`;
  const mfaHref = "/settings/security/mfa?returnTo=" + encodeURIComponent(renewalPath);
  const canTransition = !!actorId && record.canManage && (!scheduled?.amendedRent || record.rentChange?.mfaVerified);

  const pendingInScope = pending && pending.actorId === actorId && pending.command.organizationId === organizationId
    && pending.tenancyId === record.tenancyId;

  useEffect(() => {
    if (pendingInScope && !busy) retryButton.current?.focus();
  }, [pendingInScope, busy]);

  async function send(attempt: RenewalAttempt, retry = false) {
    if (inFlight.current || actorId !== attempt.actorId || organizationId !== attempt.command.organizationId
      || record.tenancyId !== attempt.tenancyId) return;
    inFlight.current = true;
    setPending(attempt);
    setBusy(true);
    setMessage(null);
    setRetryNeedsMfa(false);
    const { command } = attempt;
    try {
      const response = await fetch(`/api/v1/tenancies/${attempt.tenancyId}/renewal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [renewalExpectedActorHeader]: attempt.actorId },
        body: JSON.stringify(command),
      });
      const data = await response.json().catch(() => null);
      const result = readRenewalCommandReceipt(data, attempt.tenancyId, command);
      if (response.ok && result && response.headers.get(renewalOperationReceiptHeader) === command.operationKey
        && result.startOn === attempt.startOn && result.endOn === attempt.endOn && result.amendedRent?.amountMinor === attempt.amountMinor) {
        setChange({ id: result.renewalId, state: result.state });
        setPending(null);
        const text = result.state === "canceled" && result.amendedRent
          ? "Scheduled renewal canceled." : `Renewal ${result.state}.`;
        setMessage({ error: false, text });
        router.refresh();
      } else if (response.status >= 400 && response.status < 500 && response.headers.get(renewalRejectionHeader) === "true"
        && typeof data?.error === "string") {
        if (retry) {
          setMessage({ error: true, text: `${unconfirmed} The latest retry was rejected. ${data.error}` });
          setRetryNeedsMfa(data.code === "MFA_REQUIRED");
          return;
        }
        setPending(null);
        if (response.status === 422) {
          if (command.action === "schedule" && data.code === "RENEWAL_SOURCE_CHANGED") {
            setIneligibleVersions((versions) => [...versions, command.documentVersionId]);
            setDocumentVersionId("");
            setReviewedTerms(null);
            router.refresh();
          }
          if (command.action === "apply" && data.code === "RENEWAL_PIN_UNAVAILABLE") {
            setUnavailableRenewalId(command.renewalId);
          }
        }
        if ([401, 404, 409].includes(response.status)) setReload(true);
        setMessage({ error: true, text: data.error });
      } else {
        setMessage({ error: true, text: unconfirmed });
      }
    } catch {
      setMessage({ error: true, text: unconfirmed });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  const scope = () => ({ organizationId, operationKey: crypto.randomUUID() });

  function confirmReview(event: ChangeEvent<HTMLInputElement>) {
    const { checked, form } = event.currentTarget;
    setReviewedTerms(checked && form ? { scope: reviewScope, ...readRenewalInput(new FormData(form), changeRent) } : null);
  }

  function schedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !actorId || !record.renewalStart || !canSchedule || !selectedDocument || !confirmed) return;
    const fields = new FormData(event.currentTarget);
    const { endOn, signedRent } = readRenewalInput(fields, changeRent);
    if (fields.get("confirmed") !== "on" || endOn !== reviewedTerms.endOn || signedRent !== reviewedTerms.signedRent) {
      setReviewedTerms(null);
      return;
    }
    const reviewedRevision = record.rentChange?.revision;
    const amountMinor = signedRent === null ? null : signedRentInMinorUnits(signedRent.trim());
    if (changeRent && (!reviewedRevision || !record.rentChange?.mfaVerified || amountMinor === null
      || BigInt(amountMinor) === BigInt(record.rentMinor))) {
      setMessage({ error: true, text: "Enter the different positive rent amount from the signed renewal." });
      return;
    }
    const command: RenewalCommand = { ...scope(), action: "schedule", priorLeaseId: record.currentLeaseId, endOn,
      firstChargeOn: record.firstContinuingChargeOn, documentVersionId: selectedDocument.id, confirmed: true,
      ...(changeRent && reviewedRevision && amountMinor !== null
        ? { amendedRent: { amountMinor, expectedRevision: reviewedRevision } } : {}) };
    void send({ command, actorId, tenancyId: record.tenancyId, startOn: record.renewalStart, endOn,
      amountMinor: command.amendedRent?.amountMinor.toString() });
  }

  function transition(action: "apply" | "cancel") {
    if (locked || !actorId || !scheduled || !canTransition || (action === "apply" && (!canApply || unavailableRenewalId === scheduled.id))) return;
    void send({
      command: { ...scope(), action, renewalId: scheduled.id, approvalRevision: scheduled.amendedRent?.approvalRevision },
      actorId, tenancyId: record.tenancyId, startOn: scheduled.startOn, endOn: scheduled.endOn,
      amountMinor: scheduled.amendedRent?.amountMinor,
    });
  }

  const recoveryHref = pending && pending.command.action !== "schedule"
    ? `${renewalPath}#scheduled-renewal-${pending.command.renewalId}` : renewalPath;

  return <div className="max-w-3xl space-y-6">
    <header className="space-y-3">
      <Button asChild variant="outline"><Link href={`/app/tenancies/${record.tenancyId}/closeout`}>Return to tenancy</Link></Button>
      <h1 className="text-3xl font-semibold tracking-tight">Tenancy renewal</h1>
      <p className="break-words text-muted-foreground">{record.householdName} · {record.propertyName}</p>
    </header>
    <Card>
      <CardHeader><CardTitle>Current recorded term</CardTitle></CardHeader>
      <CardContent>
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Lease dates</dt><dd>{record.currentStart} to {record.currentEnd ?? "open-ended"}</dd></div>
          <div><dt className="text-muted-foreground">Scheduled rent</dt><dd>{rent} · {record.cadence}</dd></div>
        </dl>
      </CardContent>
    </Card>

    {message && <p role={message.error ? "alert" : "status"} className={message.error ? "text-sm text-destructive" : "text-sm"}>{message.text}</p>}
    {record.canManage && !actorId && <p role="alert" className="text-sm">Sign in again to record a renewal.</p>}
    {pending && pendingInScope && <div className="flex flex-wrap items-center gap-3">
      <Button ref={retryButton} variant="outline" disabled={busy} onClick={() => void send(pending, true)}>
        {busy ? "Saving…" : "Retry same request"}
      </Button>
      {!busy && <a href={recoveryHref} target="_blank" rel="noreferrer" className="text-sm underline">
        Check recorded renewal (opens in a new tab)
      </a>}
      {!busy && retryNeedsMfa && <a href={mfaHref} target="_blank" rel="noreferrer" className="text-sm underline">
        Verify with MFA (opens in a new tab)
      </a>}
    </div>}
    {pending && !pendingInScope && <p role="alert" className="text-sm">Reopen the renewal with the original operator account.</p>}
    {(reload || waiting) && <Button variant="outline" onClick={() => window.location.reload()}>Reload renewal</Button>}
    {canSchedule && <Card>
      <CardHeader>
        <CardTitle>Schedule a signed renewal</CardTitle>
        <CardDescription>Record a signed fixed term for the same household, currency, and billing cadence. Select the renewal PDF after it passes scanning.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={schedule}>
          <fieldset disabled={locked} className="space-y-4">
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Renewed term starts</dt><dd>{record.renewalStart}</dd></div>
              <div><dt className="text-muted-foreground">First recurring charge in the renewed term</dt><dd>{record.firstContinuingChargeOn ?? "None"}</dd></div>
            </dl>
            <label className="block space-y-1 text-sm"><span>Renewed term ends</span>
              <Input type="date" name="endOn" min={record.firstContinuingChargeOn ?? record.renewalStart ?? undefined}
                onChange={() => setReviewedTerms(null)} required /></label>
            {documents.length ? <label className="block space-y-1 text-sm"><span>Signed renewal PDF</span>
              <NativeSelect name="documentVersionId" value={selectedDocument?.id ?? ""}
                onChange={(event) => setDocumentVersionId(event.target.value)} required>
                <option value="" disabled>Select scanned PDF</option>
                {documents.map((document) => <option key={document.id} value={document.id}>{document.label}</option>)}
              </NativeSelect></label> : <Button variant="outline" asChild><Link href="/app/documents">Open documents</Link></Button>}
            {selectedDocument?.documentId && <a className="inline-block text-sm font-medium underline"
              href={`/api/v1/documents/${selectedDocument.documentId}/download?versionId=${selectedDocument.id}`}>
              Download selected renewal PDF
            </a>}
            {(!documents.length || ineligibleVersions.length > 0) && <Button type="button" variant="outline" onClick={() => router.refresh()}>
              Refresh scanned PDFs
            </Button>}
            {record.rentChange?.revision && (record.rentChange.mfaVerified ? <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={changeRent}
                onChange={(event) => setChangeRent(event.target.checked)} />
              Record a different rent from the signed renewal
            </label> : <p className="text-sm text-muted-foreground">
              <Link href={mfaHref} className="underline">Verify with MFA</Link> to record a different signed rent.
            </p>)}
            {changeRent && <label className="block space-y-1 text-sm">
              <span>New signed rent ({record.currency})</span>
              <Input name="signedRent" inputMode="decimal" maxLength={17} onChange={() => setReviewedTerms(null)} required />
            </label>}
            <label className="flex items-start gap-3 text-sm">
              <input name="confirmed" type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={confirmed}
                onChange={confirmReview} required />
              {changeRent
                ? "I reviewed the externally signed renewal and confirm its new rent, dates, and unchanged household, currency, and billing cadence."
                : "I confirm this signed renewal keeps the same household, rent, currency, and billing dates shown here."}
            </label>
            <Button type="submit" disabled={!selectedDocument || !confirmed}>Schedule renewal</Button>
          </fieldset>
        </form>
      </CardContent>
    </Card>}

    {scheduled && <Card id={`scheduled-renewal-${scheduled.id}`} className="scroll-mt-24">
      <CardHeader><CardTitle>Scheduled renewal</CardTitle>
        <CardDescription>{scheduled.startOn} to {scheduled.endOn} · First charge {scheduled.firstChargeOn ?? "none"}.
          {scheduled.amendedRent ? ` Signed rent ${formatRent(scheduled.amendedRent.amountMinor, record.currency)} · ${record.cadence}.` : null}
        </CardDescription>
        {scheduled.amendedRent && <p className="text-sm text-muted-foreground">{signedRentTiming(record, scheduled.startOn)}</p>}
        {scheduled.signedDocument && <a className="w-fit text-sm font-medium underline"
          href={`/api/v1/documents/${scheduled.signedDocument.documentId}/download?versionId=${scheduled.signedDocument.versionId}`}>
          Download reviewed renewal PDF
        </a>}
      </CardHeader>
      {canTransition ? <CardContent className="flex flex-wrap gap-3">
        {canApply ? <Button disabled={locked || unavailableRenewalId === scheduled.id}
          onClick={() => transition("apply")}>
          Apply dated renewal
        </Button> : !scheduled.amendedRent && <p className="basis-full text-sm text-muted-foreground">
          Apply during the renewal term while the same household holds possession and before the first recurring charge date has passed.
        </p>}
        {signedChangeBlocked && <p className="basis-full text-sm text-muted-foreground">Cancel the scheduled record to release its reserved PDF.</p>}
        <Button type="button" variant="outline" disabled={locked}
          onClick={() => transition("cancel")}>
          Cancel scheduled renewal
        </Button>
      </CardContent> : actorId && scheduled.amendedRent && record.rentChange && <CardContent>
        <Link href={mfaHref} className="text-sm underline">Verify with MFA to update this signed rent change</Link>
      </CardContent>}
    </Card>}
    {record.renewals.some((renewal) => renewal.state !== "scheduled") && <Card>
      <CardHeader><CardTitle>Renewal history</CardTitle></CardHeader>
      <CardContent><ul className="divide-y text-sm">
        {record.renewals.filter((renewal) => renewal.state !== "scheduled").map((renewal) => <li key={renewal.id} id={`scheduled-renewal-${renewal.id}`} className="flex scroll-mt-24 flex-wrap justify-between gap-2 py-3">
          <div><p>{renewal.startOn} to {renewal.endOn}</p>
            {renewal.amendedRent && <p className="text-muted-foreground">Signed rent {formatRent(renewal.amendedRent.amountMinor, record.currency)}</p>}
            <p className="text-muted-foreground">Previous term {renewal.priorStart} to {renewal.priorEnd}</p>
            {renewal.signedDocument && <a className="inline-block font-medium underline"
              href={`/api/v1/documents/${renewal.signedDocument.documentId}/download?versionId=${renewal.signedDocument.versionId}`}>
              Download reviewed renewal PDF
            </a>}
          </div>
          <span className="capitalize">{renewal.state}</span>
        </li>)}
      </ul></CardContent>
    </Card>}
    {!scheduled && !record.canSchedule && <p className="text-sm text-muted-foreground">Fixed-term renewal scheduling is available for an active tenancy with an eligible current rent schedule and property permissions.</p>}
  </div>;
}
