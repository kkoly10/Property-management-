"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { MfaSetup } from "@/app/settings/security/mfa/mfa-setup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";
import { evidenceFileTypes, evidenceLabels, evidencePacketSchema, evidenceScoreSourceLabels, evidenceScoreSources,
  evidenceAuthenticatorNotice, evidenceUploadGrantSchema, offeredEvidenceTypes, rentalEvidenceBucket, rentalEvidenceMaxBytes, type EvidencePacket,
  type EvidenceScoreSource, type EvidenceType } from "@/lib/validation/rental-evidence";

const api = "/api/v1/rental-applications/evidence";
const fileStatus = {
  awaiting_upload: "Upload not verified",
  quarantined: "Waiting for security scan",
  scanning: "Checking file",
  clean: "Ready",
  rejected: "Remove and replace this file",
} satisfies Record<EvidencePacket["files"][number]["status"], string>;

/** Upload choices: retired types (a credit report) only when this application's requirements already name them. */
function uploadTypes(packet: EvidencePacket) {
  return offeredEvidenceTypes(packet.allowedDocumentTypes,
    [...packet.requirements.requiredDocumentTypes, ...packet.requestedDocumentTypes]);
}
function needsScan(file: EvidencePacket["files"][number]) {
  return file.status === "quarantined" || file.status === "scanning";
}

class EvidenceRequestError extends Error {
  constructor(message: string, readonly code?: string, readonly status?: number) { super(message); }
}

async function requestEvidence(url: string, command?: Record<string, unknown>, signal?: AbortSignal) {
  const response = await fetch(url, command ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command) }
    : { cache: "no-store", signal });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new EvidenceRequestError(body?.error ?? "Private evidence could not be loaded.", body?.code, response.status);
  return body;
}

function ApplicantAccount({ email, returnTo }: { email: string; returnTo: string }) {
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setBusy(true);
    setMessage("");
    try {
      const supabase = createClient();
      if (mode === "new") {
        const result = await supabase.auth.signUp({ email, password,
          options: { emailRedirectTo: new URL(returnTo, window.location.origin).href } });
        if (result.error) throw new Error();
        if (!result.data.session) {
          setMessage("Check your email to finish setup, then return here to sign in.");
          return;
        }
      } else {
        const result = await supabase.auth.signInWithPassword({ email, password });
        if (result.error) throw new Error();
      }
      window.location.assign(returnTo);
    } catch {
      setMessage("Account access could not be confirmed. Check your details and try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-4 rounded-xl border bg-card p-5">
    <p className="text-sm text-muted-foreground">Use your application email to secure access to these documents.</p>
    <p className="rounded-md border bg-muted/40 p-3 text-sm">{evidenceAuthenticatorNotice}</p>
    <form className="space-y-4" onSubmit={authenticate}>
      <div><Label htmlFor="evidence-account-email">Application email</Label><Input id="evidence-account-email" className="mt-2" value={email} readOnly /></div>
      <div><Label htmlFor="evidence-account-password">Password</Label><Input key={mode} id="evidence-account-password" name="password"
        className="mt-2" type="password" required minLength={mode === "new" ? 12 : undefined}
        autoComplete={mode === "new" ? "new-password" : "current-password"} /></div>
      <Button type="submit" disabled={busy}>{mode === "new" ? "Create applicant account" : "Sign in"}</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={() => { setMode(mode === "new" ? "existing" : "new"); setMessage(""); }}>
        {mode === "new" ? "Use existing account" : "Create an account"}
      </Button>
      {message ? <p role="status" className="text-sm">{message}</p> : null}
    </form>
  </div>;
}

export function ApplicationEvidence({ reference, returnTo, verifiedApplicationEmail }: {
  reference: string; returnTo: string; verifiedApplicationEmail?: string;
}) {
  if (verifiedApplicationEmail) return <ApplicantAccount email={verifiedApplicationEmail} returnTo={returnTo} />;
  return <PacketEditor key={reference} reference={reference} returnTo={returnTo} />;
}

function PacketEditor({ reference, returnTo }: { reference: string; returnTo: string }) {
  const [packet, setPacket] = useState<EvidencePacket | null>(null);
  const [error, setError] = useState("");
  const [needsMfa, setNeedsMfa] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [consent, setConsent] = useState(false);
  const [score, setScore] = useState("");
  const [scoreSource, setScoreSource] = useState<EvidenceScoreSource | "">("");
  const [scoreObservedOn, setScoreObservedOn] = useState("");
  const [acknowledgedVersion, setAcknowledgedVersion] = useState<string | null>();
  const [alternatives, setAlternatives] = useState<EvidenceType[]>([]);
  const [documentType, setDocumentType] = useState<EvidenceType | "">("");
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const update = useCallback((incoming: unknown) => {
    const parsed = evidencePacketSchema.parse(incoming);
    setPacket(parsed);
    setConsent(parsed.consented === true);
    setScore(parsed.score === null ? "" : String(parsed.score));
    setScoreSource(parsed.scoreSource ?? "");
    setScoreObservedOn(parsed.scoreObservedOn ?? "");
    setAcknowledgedVersion(undefined);
    setAlternatives(parsed.alternativeDocumentTypes);
    const offered = uploadTypes(parsed);
    setDocumentType((value) => value && offered.includes(value) ? value : offered[0] ?? "");
  }, []);
  const report = useCallback((cause: unknown) => {
    if (cause instanceof EvidenceRequestError && cause.code === "EVIDENCE_RECENT_MFA_REQUIRED") setNeedsMfa(true);
    else setError(cause instanceof EvidenceRequestError ? cause.message : "The packet could not be updated.");
  }, []);
  const refresh = useCallback(async () => {
    try { update(await requestEvidence(`${api}?ref=${reference}`)); }
    catch (cause) { report(cause); }
  }, [reference, report, update]);
  const refreshScanStatus = useCallback(async (expectedVersion: number, signal: AbortSignal) => {
    const received = evidencePacketSchema.parse(await requestEvidence(`${api}?ref=${reference}`, undefined,
      AbortSignal.any([signal, AbortSignal.timeout(8_000)])));
    if (signal.aborted) return false;
    if (received.version !== expectedVersion) {
      setError("This application changed in another window. Reload it before continuing.");
      return false;
    }
    setPacket((current) => current?.version === expectedVersion
      ? { ...current, files: received.files, currentRequirementsVersion: received.currentRequirementsVersion }
      : current);
    return received.files.some(needsScan);
  }, [reference]);
  useEffect(() => {
    let active = true;
    void requestEvidence(`${api}?ref=${reference}`).then((data) => { if (active) update(data); })
      .catch((cause: unknown) => { if (active) report(cause); });
    return () => { active = false; };
  }, [reference, report, update]);

  const pendingCount = packet?.files.filter(needsScan).length ?? 0;
  const packetVersion = packet?.version;
  const packetBound = packet?.bound === true;
  useEffect(() => {
    if (!packetVersion || !packetBound || !pendingCount || busy || refreshing || needsMfa) return;
    const version = packetVersion;
    const controller = new AbortController();
    let timer: number | undefined;
    let running = false;
    let polls = 0;
    const schedule = (delay: number) => {
      if (document.visibilityState === "visible" && !controller.signal.aborted) {
        timer = window.setTimeout(() => void poll(), delay);
      }
    };
    async function poll() {
      running = true;
      let pending = true;
      try {
        pending = await refreshScanStatus(version, controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted && cause instanceof EvidenceRequestError
          && (cause.status === 401 || cause.status === 403 || cause.status === 404)) {
          pending = false;
          setPacket(null);
          report(cause);
        }
      } finally {
        running = false;
      }
      polls++;
      if (pending) schedule(polls < 12 ? 3_000 : 12_000);
    }
    const onVisibilityChange = () => {
      window.clearTimeout(timer);
      if (!running) schedule(0);
    };
    schedule(3_000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [busy, needsMfa, packetBound, packetVersion, pendingCount, refreshScanStatus, refreshing, report]);

  async function refreshFiles() {
    if (!packet || busy || refreshing) return;
    setRefreshing(true);
    setError("");
    try { await refreshScanStatus(packet.version, AbortSignal.timeout(8_000)); }
    catch (cause) { report(cause); }
    finally { setRefreshing(false); }
  }

  async function perform(command: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { update(await requestEvidence(api, { reference, ...command })); }
    catch (cause) { report(cause); }
    finally { setBusy(false); }
  }
  async function upload() {
    if (busy || !packet || !file || !documentType) return;
    const contentType = evidenceFileTypes.find((type) => type === file.type);
    if (!contentType || file.size < 1 || file.size > rentalEvidenceMaxBytes) {
      setError("Choose a PDF, JPEG, or PNG up to 8 MB."); return;
    }
    setBusy(true);
    setError("");
    try {
      const bytes = await file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const fileId = crypto.randomUUID();
      const grant = evidenceUploadGrantSchema.parse(await requestEvidence(api, { action: "start", reference, version: packet.version,
        fileId, documentType, contentType, sizeBytes: file.size, sha256 }));
      if (grant.id !== fileId) throw new Error();
      const uploadResult = await createClient().storage.from(rentalEvidenceBucket).upload(grant.objectKey, bytes,
        { contentType, upsert: false, cacheControl: "0" });
      if (uploadResult.error) throw new EvidenceRequestError("The file could not be uploaded. Remove the pending upload and retry.");
      await requestEvidence(api, { action: "finalize", reference, fileId });
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
    } catch (cause) { report(cause); }
    finally { await refresh(); setBusy(false); }
  }
  async function verifyUpload(fileId: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await requestEvidence(api, { action: "finalize", reference, fileId }); }
    catch (cause) { report(cause); }
    finally { await refresh(); setBusy(false); }
  }

  if (needsMfa) return <MfaSetup returnTo={returnTo} requireChallenge />;
  if (!packet) return <p role={error ? "alert" : "status"} className="text-sm">{error || "Opening your packet…"}</p>;
  if (!packet.bound) return <div className="space-y-4"><p className="text-sm">Link this account to the application you verified.</p>
    <Button disabled={busy} onClick={() => void perform({ action: "bind" })}>Link this application</Button>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}</div>;
  const editable = packet.status === "draft" || packet.status === "changes_requested";
  const requirementsChanged = packet.currentRequirementsVersion !== packet.requirements.requirementsVersion;
  const acknowledgeRequirementsChange = acknowledgedVersion === packet.currentRequirementsVersion;
  const incompleteFiles = packet.files.some((item) => item.status !== "clean");
  const offeredTypes = uploadTypes(packet);
  // Crecy no longer asks for a self-reported credit score. One saved earlier stays visible so it can be cleared.
  const showScore = packet.allowScore && packet.score !== null;

  return <div className="space-y-6">
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">Application requirements</h2>
      <p className="whitespace-pre-wrap break-words text-sm">{packet.requirements.criteriaText}</p>
      {packet.requirements.requiredDocumentTypes.length ? <ul className="list-inside list-disc text-sm">
        {packet.requirements.requiredDocumentTypes.map((type) => <li key={type}>{evidenceLabels[type]}</li>)}</ul> : null}
      {packet.requirements.acceptedAlternatives ? <p className="whitespace-pre-wrap break-words text-sm">{packet.requirements.acceptedAlternatives}</p> : null}
      {requirementsChanged ? <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
        <p>The landlord updated the listing after you applied. The requirements shown here still apply to this application.</p>
        {editable ? <label className="flex items-start gap-2"><input type="checkbox" checked={acknowledgeRequirementsChange}
          onChange={(event) => setAcknowledgedVersion(event.target.checked ? packet.currentRequirementsVersion : undefined)} /> I understand the listing has changed.</label> : null}
      </div> : null}
      {packet.requestedDocumentTypes.length ? <p className="text-sm font-medium">The landlord requested changes to {packet.requestedDocumentTypes.map((type) => evidenceLabels[type].toLowerCase()).join(", ")}.</p> : null}
    </section>
    {editable ? <section className="space-y-4 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">Share your documents</h2>
      <p className="whitespace-pre-wrap break-words text-sm">{packet.noticeText}</p>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> I agree to share the information described above.</label>
      {showScore ? <div><Label htmlFor="evidence-score">Self-reported credit score (optional, unverified)</Label>
        <Input id="evidence-score" className="mt-2 max-w-36" type="number" inputMode="numeric" min={1} max={999}
          value={score} onChange={(event) => setScore(event.target.value)} /></div> : null}
      {showScore && score ? <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="evidence-score-source">Score source (optional)</Label><select id="evidence-score-source" className="mt-2 block max-w-full rounded-md border p-2 text-base"
          value={scoreSource} onChange={(event) => setScoreSource(evidenceScoreSources.find((source) => source === event.target.value) ?? "")}>
          <option value="">Choose the source</option>
          {evidenceScoreSources.map((source) => <option key={source} value={source}>{evidenceScoreSourceLabels[source]}</option>)}</select></div>
        <div><Label htmlFor="evidence-score-observed">Score date (optional)</Label><Input id="evidence-score-observed" className="mt-2"
          type="date" max={new Date().toISOString().slice(0, 10)} value={scoreObservedOn} onChange={(event) => setScoreObservedOn(event.target.value)} /></div>
      </div> : null}
      {packet.requirements.acceptedAlternatives ? <fieldset className="space-y-2 text-sm"><legend className="font-medium">I’d like to use the listed alternative for</legend>
        {packet.requirements.requiredDocumentTypes.map((type) => <label key={type} className="flex items-center gap-2">
          <input type="checkbox" checked={alternatives.includes(type)} onChange={(event) => setAlternatives((previous) => event.target.checked
            ? [...previous, type] : previous.filter((item) => item !== type))} /> {evidenceLabels[type]}</label>)}</fieldset> : null}
      <Button variant="outline" disabled={busy || !consent} onClick={() => void perform({ action: "save", version: packet.version,
        score: score === "" ? null : Number(score), scoreSource: score ? scoreSource || null : null,
        scoreObservedOn: score ? scoreObservedOn || null : null, alternativeDocumentTypes: alternatives, noticeVersion: packet.noticeVersion,
        noticeSha256: packet.noticeSha256 })}>Save draft</Button>
    </section> : null}
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">Your files</h2>
        <Button variant="outline" size="sm" disabled={busy || refreshing} onClick={() => void refreshFiles()}>Refresh scan status</Button></div>
      {packet.files.length ? <p role="status" className="text-sm text-muted-foreground">
        {pendingCount ? `Checking ${pendingCount} ${pendingCount === 1 ? "file" : "files"}. This page updates automatically, and scans continue if you leave.`
          : incompleteFiles ? "Finish verification or replace files that could not be checked." : "All uploaded files are ready."}
      </p> : null}
      <ul className="space-y-2 text-sm">{packet.files.map((item) => <li key={item.id} className="flex flex-wrap items-center gap-3">
        <span>{evidenceLabels[item.documentType]} · {fileStatus[item.status]}</span>
        {item.status === "clean" ? <a className="text-primary underline" href={`${api}/file?ref=${reference}&fileId=${item.id}`}>Download</a> : null}
        {editable && item.status === "awaiting_upload" ? <Button variant="outline" size="sm" disabled={busy}
          onClick={() => void verifyUpload(item.id)}>Verify upload</Button> : null}
        {editable ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => void perform({ action: "remove", fileId: item.id, version: packet.version })}>Remove</Button> : null}
      </li>)}</ul>
      {editable && packet.consented && consent ? <div className="space-y-3">
        <Label htmlFor="evidence-document-type">Document type</Label><select id="evidence-document-type" className="block max-w-full rounded-md border p-2 text-sm"
          value={documentType} onChange={(event) => setDocumentType(offeredTypes.find((type) => type === event.target.value) ?? "")}>
          {offeredTypes.map((type) => <option key={type} value={type}>{evidenceLabels[type]}</option>)}</select>
        <p className="text-sm text-muted-foreground">Redact sensitive account or government identification numbers in the file before uploading.</p>
        <Input ref={fileInput} aria-label="Application document" type="file" accept={evidenceFileTypes.join(",")}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        <Button variant="outline" disabled={busy || !file || !documentType} onClick={() => void upload()}>Upload document</Button>
      </div> : null}
    </section>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {editable ? <Button disabled={busy || incompleteFiles || !packet.consented || !consent || (requirementsChanged && !acknowledgeRequirementsChange)}
      onClick={() => void perform({ action: "submit", version: packet.version, acknowledgeRequirementsChange,
        currentRequirementsVersion: packet.currentRequirementsVersion })}>Submit for landlord review</Button>
      : <p role="status" className="text-sm font-medium">{packet.status === "selected" ? "The landlord selected your application for lease preparation." : "Your packet is submitted for landlord review."}</p>}
  </div>;
}
