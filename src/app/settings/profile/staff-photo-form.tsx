"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, ImageUp, LoaderCircle, ShieldCheck, Trash2 } from "lucide-react";
import { StaffAvatar } from "@/components/staff/staff-avatar";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { uploadPrivateDocument, waitForScan } from "@/lib/documents/upload-client";
import { largestPhotoInputBytes, squareProfilePhoto } from "@/lib/staff/photo-crop";
import type { StaffPhotoUploadStatus } from "@/lib/validation/staff-photos";

export const staffPhotoCopy = {
  "en-US": {
    choose: "Choose a photo", replace: "Choose another photo", use: "Use this photo", cancel: "Cancel", remove: "Remove photo",
    preparing: "Preparing…", uploading: "Uploading…", saving: "Saving…", removing: "Removing…",
    checking: "Checking your photo", checkingDetail: "Every file is scanned before anyone else can see it. This usually takes under a minute.",
    live: "Your photo is live", liveDetail: "Residents see it on repair requests assigned to you.",
    rejected: "That photo did not pass the safety check", rejectedDetail: "Choose a different photo.",
    removed: "Your photo was removed. Residents and colleagues now see your initials.",
    tooLarge: "Choose a photo smaller than 20 MB.", wrongType: "Choose a JPEG or PNG photo.",
    failed: "The photo could not be saved. Try again.",
    preview: "Preview of your new photo", current: "Your profile photo",
    privacy: "We crop it to a square and remove the camera's location data before it leaves your device.",
  },
  "es-MX": {
    choose: "Elegir una foto", replace: "Elegir otra foto", use: "Usar esta foto", cancel: "Cancelar", remove: "Quitar foto",
    preparing: "Preparando…", uploading: "Subiendo…", saving: "Guardando…", removing: "Quitando…",
    checking: "Revisando tu foto", checkingDetail: "Cada archivo se revisa antes de que alguien más lo vea. Suele tardar menos de un minuto.",
    live: "Tu foto está visible", liveDetail: "Los residentes la ven en las solicitudes de reparación que tienes asignadas.",
    rejected: "La foto no pasó la revisión de seguridad", rejectedDetail: "Elige otra foto.",
    removed: "Quitamos tu foto. Los residentes y tus colegas ahora ven tus iniciales.",
    tooLarge: "Elige una foto de menos de 20 MB.", wrongType: "Elige una foto JPEG o PNG.",
    failed: "No se pudo guardar la foto. Inténtalo de nuevo.",
    preview: "Vista previa de tu nueva foto", current: "Tu foto de perfil",
    privacy: "La recortamos en cuadrado y quitamos los datos de ubicación de la cámara antes de que salga de tu dispositivo.",
  },
};

type Locale = keyof typeof staffPhotoCopy;
type Busy = null | "preparing" | "uploading" | "saving" | "removing";

export function StaffPhotoForm({ organizationId, membershipId, name, initialStatus, hasPhoto, disabled, locale = "en-US" }: {
  organizationId: string; membershipId: string; name: string | null; initialStatus: StaffPhotoUploadStatus | null;
  hasPhoto: boolean; disabled: boolean; locale?: Locale;
}) {
  const copy = staffPhotoCopy[locale];
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<{ file: File; url: string } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [status, setStatus] = useState<StaffPhotoUploadStatus | null>(initialStatus);
  const [message, setMessage] = useState<{ kind: "error" | "done"; text: string } | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);

  useEffect(() => () => { if (chosen) URL.revokeObjectURL(chosen.url); }, [chosen]);
  useEffect(() => {
    if (!checkingId) return;
    let cancelled = false;
    void waitForScan(checkingId, { cancelled: () => cancelled }).then((result) => {
      if (cancelled || result === "pending") return;
      setStatus(result);
      setCheckingId(null);
      router.refresh();
    });
    return () => { cancelled = true; };
  }, [checkingId, router]);

  async function choose(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    setMessage(null);
    if (!file) return;
    if (file.type !== "image/jpeg" && file.type !== "image/png") return setMessage({ kind: "error", text: copy.wrongType });
    if (file.size > largestPhotoInputBytes) return setMessage({ kind: "error", text: copy.tooLarge });
    setBusy("preparing");
    try {
      const square = await squareProfilePhoto(file);
      setChosen({ file: square, url: URL.createObjectURL(square) });
    } catch (error) {
      setMessage({ kind: "error", text: error instanceof Error ? error.message : copy.failed });
    } finally {
      setBusy(null);
    }
  }

  async function save(documentId: string | null) {
    const response = await fetch(`/api/v1/staff/${membershipId}/photo`, {
      method: "PUT",
      headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({ organizationId, documentId }),
    });
    const body = await response.json().catch(() => ({})) as { uploadStatus?: string | null; error?: string };
    if (!response.ok) throw new Error(body.error ?? copy.failed);
    return body;
  }

  async function usePhoto() {
    if (!chosen) return;
    setMessage(null);
    try {
      setBusy("uploading");
      const uploaded = await uploadPrivateDocument({
        organizationId, parent: { type: "organization_membership", id: membershipId },
        documentType: "staff_profile_photo", title: "Profile photo", file: chosen.file,
      });
      setBusy("saving");
      await save(uploaded.documentId);
      setStatus("quarantined");
      setCheckingId(uploaded.documentId);
      setChosen(null);
    } catch (error) {
      setMessage({ kind: "error", text: error instanceof Error ? error.message : copy.failed });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setMessage(null);
    setBusy("removing");
    try {
      await save(null);
      setStatus(null);
      setMessage({ kind: "done", text: copy.removed });
      router.refresh();
    } catch (error) {
      setMessage({ kind: "error", text: error instanceof Error ? error.message : copy.failed });
    } finally {
      setBusy(null);
    }
  }

  const live = status === "clean" && hasPhoto;
  const checking = status === "quarantined" || status === "scanning";
  const working = busy !== null;
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <StaffAvatar membershipId={membershipId} name={name} hasPhoto={live} size="xl"
          src={chosen?.url} alt={chosen ? copy.preview : copy.current} />
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-2">
            {chosen ? <>
              <Button type="button" onClick={usePhoto} disabled={disabled || working}>
                {working ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
                {busy === "uploading" ? copy.uploading : busy === "saving" ? copy.saving : copy.use}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setChosen(null)} disabled={working}>{copy.cancel}</Button>
            </> : <>
              <Button type="button" variant={live || checking ? "outline" : "default"} disabled={disabled || working || checking}
                onClick={() => input.current?.click()}>
                {busy === "preparing" ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <ImageUp aria-hidden="true" className="h-4 w-4" />}
                {busy === "preparing" ? copy.preparing : live ? copy.replace : copy.choose}
              </Button>
              {live || status === "rejected" ? (
                <Button type="button" variant="ghost" onClick={remove} disabled={disabled || working}>
                  <Trash2 aria-hidden="true" className="h-4 w-4" />{busy === "removing" ? copy.removing : copy.remove}
                </Button>
              ) : null}
            </>}
          </div>
          <p className="max-w-md text-xs leading-5 text-muted-foreground">{copy.privacy}</p>
          <input ref={input} type="file" accept="image/jpeg,image/png" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={choose} />
        </div>
      </div>
      {checking ? (
        <Alert variant="info" aria-live="polite">
          <LoaderCircle aria-hidden="true" className="h-5 w-5 animate-spin" />
          <AlertTitle>{copy.checking}</AlertTitle><AlertDescription>{copy.checkingDetail}</AlertDescription>
        </Alert>
      ) : live && !message ? (
        <Alert variant="success"><ShieldCheck aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.live}</AlertTitle><AlertDescription>{copy.liveDetail}</AlertDescription></Alert>
      ) : status === "rejected" ? (
        <Alert variant="destructive"><CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.rejected}</AlertTitle><AlertDescription>{copy.rejectedDetail}</AlertDescription></Alert>
      ) : null}
      {message ? <p role={message.kind === "error" ? "alert" : "status"}
        className={message.kind === "error" ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{message.text}</p> : null}
    </div>
  );
}
