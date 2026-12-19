"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setDisplayNameSchema } from "@/lib/validation/staff-photos";

export const displayNameCopy = {
  "en-US": {
    label: "Your name", placeholder: "Marcus Delgado",
    hint: "Residents see your first name and last initial. Colleagues see your full name.",
    save: "Save name", saving: "Saving…", saved: (name: string) => `Saved. Residents see you as ${name}.`,
    failed: "Your name could not be saved. Try again.",
  },
  "es-MX": {
    label: "Tu nombre", placeholder: "Marcus Delgado",
    hint: "Los residentes ven tu nombre y la inicial de tu apellido. Tus colegas ven tu nombre completo.",
    save: "Guardar nombre", saving: "Guardando…", saved: (name: string) => `Guardado. Los residentes te ven como ${name}.`,
    failed: "No se pudo guardar tu nombre. Inténtalo de nuevo.",
  },
};

export function DisplayNameForm({ initialName, disabled, locale = "en-US" }: {
  initialName: string | null; disabled: boolean; locale?: keyof typeof displayNameCopy;
}) {
  const copy = displayNameCopy[locale];
  const router = useRouter();
  const [name, setName] = useState(initialName ?? "");
  const [saved, setSaved] = useState(initialName ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "done"; text: string } | null>(null);
  const idempotencyKey = useRef<string | null>(null);

  function changed(value: string) {
    setName(value);
    setMessage(null);
    idempotencyKey.current = null;
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = setDisplayNameSchema.safeParse({ displayName: name });
    if (!parsed.success) return setMessage({ kind: "error", text: parsed.error.issues[0]?.message ?? copy.failed });
    setBusy(true);
    setMessage(null);
    idempotencyKey.current ??= crypto.randomUUID();
    try {
      const response = await fetch("/api/v1/settings/display-name", {
        method: "PUT",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey.current },
        body: JSON.stringify(parsed.data),
      });
      const body = await response.json().catch(() => ({})) as { displayName?: string; publicName?: string | null; error?: string };
      if (!response.ok || !body.displayName) {
        idempotencyKey.current = null;
        return setMessage({ kind: "error", text: body.error ?? copy.failed });
      }
      idempotencyKey.current = null;
      setName(body.displayName);
      setSaved(body.displayName);
      setMessage({ kind: "done", text: copy.saved(body.publicName ?? body.displayName) });
      router.refresh();
    } catch {
      idempotencyKey.current = null;
      setMessage({ kind: "error", text: copy.failed });
    } finally {
      setBusy(false);
    }
  }

  const unchanged = name.trim().replace(/\s+/g, " ") === saved;
  return (
    <form onSubmit={submit} className="space-y-3" aria-label={copy.label}>
      <div className="space-y-2">
        <Label htmlFor="display-name">{copy.label}</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input id="display-name" autoComplete="name" maxLength={80} value={name} placeholder={copy.placeholder}
            onChange={(event) => changed(event.target.value)} disabled={disabled || busy}
            aria-describedby="display-name-hint" className="sm:max-w-sm" />
          <Button type="submit" variant="secondary" disabled={disabled || busy || unchanged}>
            {busy ? <><LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />{copy.saving}</> : copy.save}
          </Button>
        </div>
        <p id="display-name-hint" className="text-sm text-muted-foreground">{copy.hint}</p>
      </div>
      {message ? (
        <p role={message.kind === "error" ? "alert" : "status"}
          className={message.kind === "error" ? "flex items-center gap-2 text-sm text-destructive" : "flex items-center gap-2 text-sm text-emerald-700"}>
          {message.kind === "error" ? <CircleAlert aria-hidden="true" className="h-4 w-4 shrink-0" /> : <CircleCheck aria-hidden="true" className="h-4 w-4 shrink-0" />}
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
