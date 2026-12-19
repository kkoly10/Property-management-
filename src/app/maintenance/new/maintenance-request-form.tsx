"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, CheckCircle2, LoaderCircle, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { createClient } from "@/lib/supabase/client";
import { maintenanceRequestReceipt, maintenanceRequestRejection, type MaintenanceRequestReceipt } from "@/lib/validation/maintenance";
import type { MaintenanceTenancy } from "@/lib/data/maintenance";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { maintenanceCategories, maintenanceCopy } from "@/lib/operations/resident-maintenance-copy";
import { portalHref } from "@/lib/portal-href";
import { maintenanceFormCopy, spanishMaintenanceRejections } from "./maintenance-form-copy";
import { displayPhone } from "@/components/living/property-contact";

type SubmissionState = "idle" | "compressing" | "uploading" | "submitting" | "unconfirmed" | "complete" | "error";
type Submission = { key: string; body: string };
const draftKey = "crecy:maintenance-request-draft:v1";
class MaintenanceValidationError extends Error {}

async function sha256Hex(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function compressEvidence(file: File) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot prepare the photo.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
  if (!blob) throw new Error("This photo could not be compressed.");
  const basename = file.name.replace(/\.[^.]+$/, "") || "maintenance-photo";
  return new File([blob], `${basename}.jpg`, { type: "image/jpeg", lastModified: file.lastModified });
}

async function uploadEvidence(file: File, tenancy: MaintenanceTenancy, title: string) {
  const checksum = await sha256Hex(file);
  const grantResponse = await fetch("/api/v1/documents/upload-grants", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({
      organizationId: tenancy.organizationId, parent: { type: "tenancy", id: tenancy.tenancyId },
      documentType: "maintenance_evidence", title: `Maintenance evidence — ${title}`,
      originalFilename: file.name, mimeType: file.type, sizeBytes: file.size,
    }),
  });
  const grant = await grantResponse.json() as { uploadUrl?: string; grantId?: string; storagePath?: string; error?: string };
  if (!grantResponse.ok || !grant.uploadUrl || !grant.grantId || !grant.storagePath) throw new Error(grant.error ?? "A photo upload could not be prepared.");
  const token = new URL(grant.uploadUrl).searchParams.get("token");
  if (!token) throw new Error("A private upload token is missing.");
  const uploaded = await createClient().storage.from("private-documents").uploadToSignedUrl(grant.storagePath, token, file, { contentType: file.type, upsert: false });
  if (uploaded.error) throw uploaded.error;
  const finalizeResponse = await fetch("/api/v1/documents/finalize", {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ grantId: grant.grantId, sha256Hex: checksum }),
  });
  const finalized = await finalizeResponse.json() as { documentId?: string; error?: string };
  if (!finalizeResponse.ok || !finalized.documentId) throw new Error(finalized.error ?? "A photo could not be verified.");
  return finalized.documentId;
}

export function MaintenanceRequestForm({
  tenancies, disabled, locale = "en-US", propertyPhoneE164 = null,
}: {
  tenancies: MaintenanceTenancy[];
  disabled: boolean;
  locale?: AuthEntryLocale;
  /** The property team's published phone, shown in the emergency notice when there is exactly one. */
  propertyPhoneE164?: string | null;
}) {
  const copy = maintenanceFormCopy[locale];
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const submission = useRef<Submission | null>(null);
  const inFlight = useRef(false);
  const [state, setState] = useState<SubmissionState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [fileCount, setFileCount] = useState(0);
  const [priority, setPriority] = useState("medium");
  const busy = state === "compressing" || state === "uploading" || state === "submitting";
  const locked = disabled || busy || state === "unconfirmed" || state === "complete";

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey) ?? "null") as Record<string, string> | null;
      if (!draft) return;
      for (const [name, value] of Object.entries(draft)) {
        const field = form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
        if (field) field.value = value;
      }
    } catch { localStorage.removeItem(draftKey); }
  }, []);

  function saveDraft() {
    if (!formRef.current) return;
    const form = new FormData(formRef.current);
    const fields = ["tenancyId", "category", "title", "description", "priorityRequested", "accessPermission", "preferredStart", "preferredEnd"];
    localStorage.setItem(draftKey, JSON.stringify(Object.fromEntries(fields.map((field) => [field, String(form.get(field) ?? "")]))));
  }

  async function prepareSubmission(form: FormData): Promise<Submission> {
    const tenancy = tenancies.find((item) => item.tenancyId === form.get("tenancyId"));
    const title = String(form.get("title") ?? "").trim();
    const files = form.getAll("evidence").filter((value): value is File => value instanceof File && value.size > 0);
    if (!tenancy) throw new MaintenanceValidationError(copy.missingHome);
    if (files.length > 5) throw new MaintenanceValidationError(copy.tooManyPhotos);
    if (files.some((file) => !["image/jpeg", "image/png"].includes(file.type) || file.size > 10 * 1024 * 1024)) {
      throw new MaintenanceValidationError(copy.invalidPhoto);
    }

    setState("compressing");
    const prepared = await Promise.all(files.map(compressEvidence));
    setState("uploading");
    const evidenceDocumentIds = await Promise.all(prepared.map((file) => uploadEvidence(file, tenancy, title)));
    const start = String(form.get("preferredStart") ?? "");
    const end = String(form.get("preferredEnd") ?? "");
    const preferredTimes = start && end ? [{ start: new Date(start).toISOString(), end: new Date(end).toISOString() }] : [];
    return {
      key: crypto.randomUUID(),
      body: JSON.stringify({
        tenancyId: tenancy.tenancyId, category: String(form.get("category")), title,
        description: String(form.get("description")), priorityRequested: String(form.get("priorityRequested")) || undefined,
        accessPermission: String(form.get("accessPermission")) || undefined, preferredTimes, evidenceDocumentIds,
      }),
    };
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || inFlight.current || state === "complete") return;
    const retry = submission.current;
    inFlight.current = true;
    setMessage(null);

    let accepted: MaintenanceRequestReceipt | undefined;
    try {
      const outgoing = retry ?? await prepareSubmission(new FormData(event.currentTarget));
      submission.current = outgoing;
      setState("submitting");
      const response = await fetch("/api/v1/maintenance-requests", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": outgoing.key }, body: outgoing.body,
      });
      const result: unknown = await response.json().catch(() => null);
      if (response.status === 201) {
        const receipt = maintenanceRequestReceipt.safeParse(result);
        if (receipt.success) accepted = receipt.data;
      }
      if (!accepted) {
        const rejection = response.status >= 400 && response.status < 500 ? maintenanceRequestRejection.safeParse(result) : null;
        const rejectionMessage = rejection?.success
          ? locale === "es-MX" ? spanishMaintenanceRejections[rejection.data.code] : rejection.data.error
          : null;
        if (rejectionMessage && !retry) {
          submission.current = null;
          setState("error");
          setMessage(rejectionMessage);
          return;
        }
        setState("unconfirmed");
        setMessage(rejectionMessage ? `${rejectionMessage} ${copy.stillUnconfirmed}` : copy.uncertainty);
      }
    } catch (error) {
      if (submission.current) {
        setState("unconfirmed");
        setMessage(copy.uncertainty);
      } else {
        setState("error");
        setMessage(error instanceof MaintenanceValidationError || (locale === "en-US" && error instanceof Error)
          ? error.message : copy.prepareFailed);
      }
    } finally {
      inFlight.current = false;
    }
    if (accepted) {
      submission.current = null;
      // The confirmed receipt is still usable when browser storage is unavailable.
      try { localStorage.removeItem(draftKey); } catch { /* Storage is optional. */ }
      setState("complete");
      setMessage(copy.sent(accepted.publicReference));
      router.push(portalHref(`/maintenance/${accepted.maintenanceRequestId}`, locale));
      router.refresh();
    }
  }

  const submitLabel = state === "compressing" ? copy.compressing : state === "uploading" ? copy.uploading
    : state === "submitting" ? copy.submitting : state === "unconfirmed" ? copy.confirm : copy.submit;
  return <form ref={formRef} onSubmit={handleSubmit} onChange={saveDraft} className="space-y-5">
    <div className="grid gap-5 sm:grid-cols-2">
      <div className="space-y-2"><Label htmlFor="maintenance-home">{copy.home}</Label><NativeSelect id="maintenance-home" name="tenancyId" required disabled={locked}>{tenancies.map((item) => <option key={item.tenancyId} value={item.tenancyId}>{item.propertyName} · {maintenanceCopy[locale].unit} {item.unitCode}</option>)}</NativeSelect></div>
      <div className="space-y-2"><Label htmlFor="maintenance-category">{copy.category}</Label><NativeSelect id="maintenance-category" name="category" required disabled={locked}>{Object.entries(maintenanceCategories[locale]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</NativeSelect></div>
    </div>
    <div className="space-y-2"><Label htmlFor="maintenance-title">{copy.title}</Label><Input id="maintenance-title" name="title" required minLength={3} maxLength={160} placeholder={copy.titleHint} disabled={locked} /></div>
    <div className="space-y-2"><Label htmlFor="maintenance-description">{copy.description}</Label><Textarea id="maintenance-description" name="description" required minLength={10} maxLength={4000} placeholder={copy.descriptionHint} disabled={locked} /></div>
    <div className="grid gap-5 sm:grid-cols-2">
      <div className="space-y-2"><Label htmlFor="maintenance-priority">{copy.urgency}</Label><NativeSelect id="maintenance-priority" name="priorityRequested" defaultValue="medium" disabled={locked} onChange={(event) => setPriority(event.target.value)} aria-describedby="maintenance-priority-hint">{Object.entries(copy.priorities).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</NativeSelect><p id="maintenance-priority-hint" className={priority === "emergency" ? "text-xs font-medium leading-5 text-foreground" : "text-xs leading-5 text-muted-foreground"}>{priority === "emergency" ? copy.emergencyPriorityHint : copy.priorityHint}</p></div>
      <div className="space-y-2"><Label htmlFor="maintenance-evidence">{copy.photos}</Label><Input id="maintenance-evidence" name="evidence" type="file" accept="image/png,image/jpeg" multiple disabled={locked} onChange={(event) => setFileCount(event.target.files?.length ?? 0)} className="file:mr-3 file:border-0 file:bg-transparent file:text-sm file:font-semibold" /><p className="text-xs leading-5 text-muted-foreground">{fileCount ? `${copy.photoCount(fileCount)} · ` : ""}{copy.photoHint}</p></div>
    </div>
    <div className="space-y-2"><Label htmlFor="maintenance-access">{copy.access}</Label><Textarea id="maintenance-access" name="accessPermission" maxLength={500} placeholder={copy.accessHint} disabled={locked} className="min-h-20" /></div>
    <fieldset className="space-y-3 rounded-lg border p-4"><legend className="px-1 text-sm font-medium">{copy.window}</legend><div className="grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="preferred-start">{copy.from}</Label><Input id="preferred-start" name="preferredStart" type="datetime-local" disabled={locked} /></div><div className="space-y-2"><Label htmlFor="preferred-end">{copy.until}</Label><Input id="preferred-end" name="preferredEnd" type="datetime-local" disabled={locked} /></div></div></fieldset>
    <Alert variant="warning"><ShieldCheck className="h-5 w-5" /><AlertTitle>{copy.emergencyTitle}</AlertTitle><AlertDescription>{copy.emergency} {propertyPhoneE164
      ? <>{copy.emergencyCallTeam} <a href={`tel:${propertyPhoneE164}`} className="font-semibold underline underline-offset-2">{displayPhone(propertyPhoneE164)}</a>.</>
      : copy.emergencyNoPhone}</AlertDescription></Alert>
    {message ? <Alert variant={state === "error" ? "destructive" : "info"}>{state === "complete" ? <CheckCircle2 className="h-5 w-5" /> : <Camera className="h-5 w-5" />}<AlertTitle>{state === "error" ? copy.failed : state === "unconfirmed" ? copy.unconfirmed : copy.complete}</AlertTitle><AlertDescription>{message}</AlertDescription></Alert> : null}
    <Button type="submit" size="lg" className="w-full" disabled={disabled || busy || state === "complete"}>{busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}{submitLabel}</Button>
  </form>;
}
