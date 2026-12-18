"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, ShieldAlert, UploadCloud } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { importSourceMimeTypes } from "@/lib/imports/source-mime";
import { createClient } from "@/lib/supabase/client";
import { documentMimeTypes, maximumDocumentSizeBytes } from "@/lib/validation/documents";

type UploadState = "idle" | "hashing" | "uploading" | "finalizing" | "complete" | "error";
/** What the security scan said about the file just uploaded, watched through the existing status route. */
type ScanWatch = "checking" | "clean" | "rejected" | "waiting" | null;
// The scan starts as soon as the upload is finalized; most files settle in seconds. Past two minutes the
// scheduled drain owns it and the form falls back to the quarantine notice instead of polling forever.
const SCAN_POLL_INTERVAL_MS = 3_000;
const SCAN_POLL_ATTEMPTS = 40;
const ownerRemittanceEvidence = "owner_remittance_evidence";
const spreadsheetCopy = {
  "en-US": {
    title: "Spreadsheet title", example: "First portfolio", file: "CSV or Excel file",
    chooseFile: "Choose a CSV or Excel file.", sizeLimit: "The spreadsheet must be 25 MB or smaller.",
    checking: "Checking spreadsheet…", uploading: "Uploading spreadsheet…", verifying: "Verifying spreadsheet…",
    submit: "Upload spreadsheet securely", failedTitle: "Upload stopped", receivedTitle: "Spreadsheet received",
    permissionDenied: "Your account cannot upload spreadsheets in this workspace. Ask a workspace administrator to upload the file.",
    failure: "The spreadsheet could not be uploaded. Check your file and workspace access, then try again.",
    received: "The upload was verified. The spreadsheet stays in quarantine until it passes the security scan.",
    scanChecking: "Checking file…", scanCheckingDetail: "The upload was verified. The spreadsheet stays in quarantine until it passes the security scan, which is running now and usually takes a few seconds.",
    scanCleanTitle: "Spreadsheet ready", scanClean: "The spreadsheet passed the security scan and is ready to import.",
    scanRejectedTitle: "File rejected", scanRejected: "The security scan rejected this spreadsheet, so it cannot be imported. Check the file and upload a clean copy.",
  },
  "es-MX": {
    title: "Título de la hoja de cálculo", example: "Primer portafolio", file: "Archivo CSV o Excel",
    chooseFile: "Elige un archivo CSV o Excel.", sizeLimit: "La hoja de cálculo debe pesar 25 MB o menos.",
    checking: "Revisando la hoja de cálculo…", uploading: "Subiendo la hoja de cálculo…", verifying: "Verificando la hoja de cálculo…",
    submit: "Sube la hoja de cálculo de forma segura", failedTitle: "No se completó la carga", receivedTitle: "Hoja de cálculo recibida",
    permissionDenied: "Tu cuenta no puede subir hojas de cálculo en este espacio de trabajo. Pide a un administrador del espacio que suba el archivo.",
    failure: "No pudimos subir la hoja de cálculo. Revisa el archivo y tu acceso al espacio de trabajo e inténtalo de nuevo.",
    received: "Verificamos la carga. La hoja de cálculo permanece en cuarentena hasta que pase el análisis de seguridad.",
    scanChecking: "Revisando el archivo…", scanCheckingDetail: "Verificamos la carga. La hoja de cálculo permanece en cuarentena hasta que pase el análisis de seguridad, que ya está en curso y suele tardar unos segundos.",
    scanCleanTitle: "Hoja de cálculo lista", scanClean: "La hoja de cálculo pasó el análisis de seguridad y está lista para importarse.",
    scanRejectedTitle: "Archivo rechazado", scanRejected: "El análisis de seguridad rechazó esta hoja de cálculo, así que no se puede importar. Revisa el archivo y sube una copia limpia.",
  },
} satisfies Record<AuthEntryLocale, object>;
const documentScanCopy = {
  scanChecking: "Checking file…", scanCheckingDetail: "Upload verified. The document stays quarantined while the security scan runs, which usually takes a few seconds.",
  scanCleanTitle: "File ready", scanClean: "The file passed the security scan and is ready to use.",
  scanRejectedTitle: "File rejected", scanRejected: "The security scan rejected this file, so it cannot be used. Check the file and upload a clean copy.",
};

type UploadPurpose = {
  spreadsheetLocale?: undefined;
  depositEvidenceProperty?: { id: string; name: string };
  signedLeaseUnitId?: string;
  showRegisterLink?: boolean;
} | {
  spreadsheetLocale: AuthEntryLocale;
  depositEvidenceProperty?: never;
  signedLeaseUnitId?: never;
  showRegisterLink?: never;
};

async function sha256Hex(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export function DocumentUploadForm({ organizationId, properties, disabled, depositEvidenceProperty, signedLeaseUnitId, showRegisterLink, spreadsheetLocale,
  initialDocumentType, initialPropertyId, returnTo }: {
  organizationId: string | null;
  properties: Array<{ id: string; name: string }>;
  disabled: boolean;
  /** Preselects the type and location when another page sends the operator here to upload one file. */
  initialDocumentType?: string;
  initialPropertyId?: string;
  /** Where that page is, so the operator can go straight back once the file is scanned. */
  returnTo?: { href: string; label: string };
} & UploadPurpose) {
  const router = useRouter();
  const spreadsheet = spreadsheetLocale ? spreadsheetCopy[spreadsheetLocale] : null;
  const allowedMimeTypes = spreadsheet ? importSourceMimeTypes : documentMimeTypes;
  const formRef = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<UploadState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [registerDocumentId, setRegisterDocumentId] = useState<string | null>(null);
  const [scan, setScan] = useState<ScanWatch>(null);
  // Each upload gets a new watch; bumping this cancels the previous one (and any watch on unmount).
  const scanWatchRun = useRef(0);
  useEffect(() => () => { scanWatchRun.current += 1; }, []);
  const busy = !["idle", "complete", "error"].includes(state);
  const scanCopy = spreadsheet ?? documentScanCopy;

  async function watchScan(documentId: string, run: number) {
    for (let attempt = 0; attempt < SCAN_POLL_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, SCAN_POLL_INTERVAL_MS));
      if (scanWatchRun.current !== run) return;
      const response = await fetch(`/api/v1/documents/scan-status?ids=${documentId}`, { cache: "no-store" }).catch(() => null);
      const body = response?.ok ? await response.json().catch(() => null) as { versions?: Array<{ documentId?: string; uploadStatus?: string }> } | null : null;
      if (scanWatchRun.current !== run) return;
      const status = body?.versions?.find((version) => version.documentId === documentId)?.uploadStatus;
      if (status === "clean") {
        setScan("clean"); setMessage(scanCopy.scanClean); router.refresh(); return;
      }
      if (status === "rejected") {
        setScan("rejected"); setMessage(scanCopy.scanRejected); router.refresh(); return;
      }
    }
    if (scanWatchRun.current !== run) return;
    setScan("waiting");
    setMessage(spreadsheet?.received ?? "Upload verified. The document is quarantined while malware scanning completes.");
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setRegisterDocumentId(null);
    setScan(null);
    const scanRun = scanWatchRun.current += 1;
    const form = new FormData(event.currentTarget);
    const file = form.get("file");
    const propertyId = spreadsheet ? "" : depositEvidenceProperty?.id ?? String(form.get("propertyId") ?? "");
    const documentType = spreadsheet ? "portfolio_import" : signedLeaseUnitId ? "signed_lease" : depositEvidenceProperty ? "deposit_evidence" : String(form.get("documentType"));
    if (!(file instanceof File) || !file.size || !organizationId) return;
    if (documentType === ownerRemittanceEvidence && !propertyId) {
      setState("error"); setMessage("Choose the property for this owner remittance evidence."); return;
    }
    if (signedLeaseUnitId && file.type !== "application/pdf") {
      setState("error"); setMessage("Choose the signed lease PDF."); return;
    }
    if (!allowedMimeTypes.some((mimeType) => mimeType === file.type)) {
      setState("error"); setMessage(spreadsheet?.chooseFile ?? "Choose a PDF, CSV, Word, PNG, JPEG, or ZIP file."); return;
    }
    if (file.size > maximumDocumentSizeBytes) {
      setState("error"); setMessage(spreadsheet?.sizeLimit ?? "Documents must be 25 MB or smaller."); return;
    }

    try {
      setState("hashing");
      const checksum = await sha256Hex(file);
      const grantResponse = await fetch("/api/v1/documents/upload-grants", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({
          organizationId,
          parent: signedLeaseUnitId ? { type: "unit", id: signedLeaseUnitId } : propertyId ? { type: "property", id: propertyId } : { type: "organization", id: organizationId },
          documentType, title: String(form.get("title")),
          originalFilename: file.name, mimeType: file.type, sizeBytes: file.size,
        }),
      });
      if (spreadsheet && grantResponse.status === 403) {
        setState("error");
        setMessage(spreadsheet.permissionDenied);
        return;
      }
      const grant = await grantResponse.json() as { uploadUrl?: string; grantId?: string; storagePath?: string; error?: string };
      if (!grantResponse.ok || !grant.uploadUrl || !grant.grantId || !grant.storagePath) throw new Error(grant.error ?? "The upload could not be prepared.");

      const token = new URL(grant.uploadUrl).searchParams.get("token");
      if (!token) throw new Error("The private upload token is missing.");
      setState("uploading");
      const uploaded = await createClient().storage.from("private-documents").uploadToSignedUrl(grant.storagePath, token, file, { contentType: file.type, upsert: false });
      if (uploaded.error) throw uploaded.error;

      setState("finalizing");
      const finalizeResponse = await fetch("/api/v1/documents/finalize", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ grantId: grant.grantId, sha256Hex: checksum }),
      });
      const finalized = await finalizeResponse.json() as { documentId?: unknown; scanStatus?: unknown; error?: string };
      if (!finalizeResponse.ok) throw new Error(finalized.error ?? "The document could not be finalized.");

      formRef.current?.reset();
      setState("complete");
      const scannedDocumentId = queueRecordId(finalized.documentId);
      const awaitingScan = Boolean(scannedDocumentId) && (finalized.scanStatus === "pending" || finalized.scanStatus === "quarantined" || finalized.scanStatus === "scanning");
      if (awaitingScan && scannedDocumentId) {
        // The finalize route already started the scan; watch it here instead of asking the operator to come back.
        setScan("checking");
        setMessage(scanCopy.scanCheckingDetail);
        void watchScan(scannedDocumentId, scanRun);
      } else if (finalized.scanStatus === "clean") {
        setScan("clean");
        setMessage(scanCopy.scanClean);
      } else {
        setMessage(spreadsheet?.received ?? "Upload verified. The document is quarantined while malware scanning completes.");
      }
      if (showRegisterLink) setRegisterDocumentId(scannedDocumentId);
      if (!spreadsheet) router.refresh();
    } catch (error) {
      setState("error");
      setMessage(spreadsheet?.failure ?? (error instanceof Error ? error.message : "The upload failed. Try again."));
    }
  }

  const buttonLabel = state === "hashing" ? spreadsheet?.checking ?? "Checking file…"
    : state === "uploading" ? spreadsheet?.uploading ?? "Uploading…"
      : state === "finalizing" ? spreadsheet?.verifying ?? "Verifying…" : spreadsheet?.submit ?? "Upload securely";

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2"><Label htmlFor="document-title">{spreadsheet?.title ?? "Title"}</Label><Input id="document-title" name="title" placeholder={spreadsheet?.example ?? (depositEvidenceProperty ? "Move-out evidence" : "Signed lease — Unit 101")} required maxLength={200} disabled={disabled || busy} /></div>
      {spreadsheet ? null : signedLeaseUnitId ? <p className="text-sm text-muted-foreground">Upload the externally signed lease PDF for this rental. It becomes selectable once scanning finishes.</p> : depositEvidenceProperty ? <p className="break-words text-sm text-muted-foreground">Upload to {depositEvidenceProperty.name}. Once the file clears scanning, select its version when recording the deduction.</p> : <>
        <div className="space-y-2"><Label htmlFor="document-type">Document type</Label><NativeSelect id="document-type" name="documentType" defaultValue={initialDocumentType ?? "signed_lease"} disabled={disabled || busy}><option value="signed_lease">Signed lease</option><option value="rental_agreement_source">Rental agreement for signature</option><option value="payment_evidence">Payment evidence (check, receipt or bank record)</option><option value="management_agreement">Signed management agreement</option><option value={ownerRemittanceEvidence}>Owner remittance evidence</option><option value="property_record">Property record</option><option value="portfolio_import">Portfolio import source</option><option value="resident_import">Resident import source</option><option value="owner_document">Owner document</option><option value="other">Other</option></NativeSelect></div>
        <div className="space-y-2"><Label htmlFor="document-property">Location</Label><NativeSelect id="document-property" name="propertyId" defaultValue={initialPropertyId && properties.some((property) => property.id === initialPropertyId) ? initialPropertyId : ""} disabled={disabled || busy}><option value="">Organization-wide</option>{properties.map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}</NativeSelect></div>
      </>}
      <div className="space-y-2"><Label htmlFor="document-file">{spreadsheet?.file ?? "File"}</Label><Input id="document-file" name="file" type="file" accept={signedLeaseUnitId ? "application/pdf" : allowedMimeTypes.join(",")} required disabled={disabled || busy} className="file:mr-3 file:border-0 file:bg-transparent file:text-sm file:font-semibold" /><p className="text-xs leading-5 text-muted-foreground">{spreadsheet?.sizeLimit ?? (signedLeaseUnitId ? "PDF. Maximum 25 MB." : "PDF, CSV, Word, PNG, JPEG, or ZIP. Maximum 25 MB.")}</p></div>
      {message ? <Alert variant={state === "error" || scan === "rejected" ? "destructive" : scan === "clean" ? "success" : "info"}>
        {scan === "checking" ? <LoaderCircle className="h-5 w-5 animate-spin" /> : scan === "rejected" ? <ShieldAlert className="h-5 w-5" />
          : state === "complete" ? <CheckCircle2 className="h-5 w-5" /> : <UploadCloud className="h-5 w-5" />}
        <AlertTitle>{state === "error" ? spreadsheet?.failedTitle ?? "Upload stopped" : scan === "checking" ? scanCopy.scanChecking
          : scan === "clean" ? scanCopy.scanCleanTitle : scan === "rejected" ? scanCopy.scanRejectedTitle : spreadsheet?.receivedTitle ?? "Upload received"}</AlertTitle>
        <AlertDescription>
          {message}
          {registerDocumentId && <Link className="mt-2 block w-fit font-semibold underline" href={{
            pathname: "/app/documents", query: { documentId: registerDocumentId },
          }}>View document record</Link>}
          {returnTo && scan === "clean" ? <Link className="mt-2 block w-fit font-semibold underline" href={returnTo.href}>{returnTo.label}</Link> : null}
        </AlertDescription>
      </Alert> : null}
      <Button type="submit" className="w-full" disabled={disabled || busy}>{busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}{buttonLabel}</Button>
    </form>
  );
}
