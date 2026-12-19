"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { LoaderCircle, MessageSquareText } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { normalizeMobileNumber, type SmsStatus } from "@/lib/validation/phone";

type View = "hidden" | "add" | "confirm" | "verified" | "paused";

const copy = {
  "en-US": {
    title: "Text messages",
    addIntro: "Add a mobile number to get updates by text. You choose which ones in the SMS column below.",
    number: "Mobile number",
    numberHint: "US, Canada or Mexico.",
    consent: "I agree to receive automated text messages from Crecy about my account at this number. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help. Consent is not a condition of any purchase or lease.",
    sendCode: "Text me a code",
    codeIntro: (last4: string) => `Enter the 6-digit code we texted to the number ending in ${last4}.`,
    code: "Code",
    verify: "Confirm",
    differentNumber: "Use a different number",
    verified: (last4: string) => `Texts go to the number ending in ${last4}. Check the SMS boxes below for the updates you want, then save.`,
    paused: (last4: string) => `You replied STOP, so texts to the number ending in ${last4} are paused. Reply START to that conversation, or remove the number and add it again.`,
    remove: "Remove number",
    invalidNumber: "Enter a US, Canadian or Mexican mobile number.",
    needConsent: "Agree to receive text messages to continue.",
    wrongCode: (left: number) => (left > 0 ? `That code is not right. ${left} ${left === 1 ? "try" : "tries"} left.` : "That code is not right. Send a new one."),
    failed: "That did not work. Try again.",
    saved: "Your number is confirmed.",
  },
  "es-MX": {
    title: "Mensajes de texto",
    addIntro: "Agrega un número de celular para recibir avisos por mensaje. Elige cuáles en la columna SMS de abajo.",
    number: "Número de celular",
    numberHint: "Estados Unidos, Canadá o México.",
    consent: "Acepto recibir mensajes de texto automáticos de Crecy sobre mi cuenta en este número. La frecuencia varía. Pueden aplicarse cargos por mensajes y datos. Responde STOP para dejar de recibirlos o HELP para ayuda. El consentimiento no es condición para ninguna compra o contrato.",
    sendCode: "Envíame un código",
    codeIntro: (last4: string) => `Escribe el código de 6 dígitos que enviamos al número que termina en ${last4}.`,
    code: "Código",
    verify: "Confirmar",
    differentNumber: "Usar otro número",
    verified: (last4: string) => `Los mensajes llegan al número que termina en ${last4}. Marca abajo las casillas SMS de los avisos que quieras y guarda.`,
    paused: (last4: string) => `Respondiste STOP, así que los mensajes al número que termina en ${last4} están en pausa. Responde START en esa conversación, o quita el número y agrégalo de nuevo.`,
    remove: "Quitar número",
    invalidNumber: "Escribe un número de celular de Estados Unidos, Canadá o México.",
    needConsent: "Acepta recibir mensajes de texto para continuar.",
    wrongCode: (left: number) => (left > 0 ? `Ese código no es correcto. Te quedan ${left} ${left === 1 ? "intento" : "intentos"}.` : "Ese código no es correcto. Pide uno nuevo."),
    failed: "No funcionó. Inténtalo de nuevo.",
    saved: "Tu número quedó confirmado.",
  },
};

/**
 * Adds, confirms and removes the one mobile number texts go to. Hidden entirely on a deployment with
 * no SMS relay, so nobody is offered a channel that cannot send.
 */
export function PhoneNumberControl({ locale = "en-US", disabled = false }: { locale?: AuthEntryLocale; disabled?: boolean }) {
  const text = copy[locale];
  const router = useRouter();
  const ids = useId();
  const [view, setView] = useState<View>("hidden");
  const [last4, setLast4] = useState("");
  const [number, setNumber] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const confirmKey = useRef<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/v1/settings/phone", { cache: "no-store" }).catch(() => null);
    const status = response?.ok ? (await response.json().catch(() => null)) as (SmsStatus & { configured: boolean }) | null : null;
    if (!status?.configured) { setView("hidden"); return; }
    if (status.verified && status.phoneLast4) { setLast4(status.phoneLast4); setView(status.optedOut ? "paused" : "verified"); return; }
    if (status.pendingLast4) { setLast4(status.pendingLast4); setView("confirm"); return; }
    setView("add");
  }, []);

  useEffect(() => {
    // The number's state lives on the server; this effect reads it once the page is interactive.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function sendCode() {
    setError(undefined);
    setNotice(undefined);
    const normalized = normalizeMobileNumber(number);
    if (!normalized) { setError(text.invalidNumber); return; }
    if (!agreed) { setError(text.needConsent); return; }
    setBusy(true);
    try {
      const response = await fetch("/api/v1/settings/phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: normalized, consent: true, locale }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) { setError(locale === "en-US" && typeof result?.error === "string" ? result.error : text.failed); return; }
      setLast4(normalized.slice(-4));
      setCode("");
      confirmKey.current = null;
      setView("confirm");
    } catch {
      setError(text.failed);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setError(undefined);
    if (!/^[0-9]{6}$/.test(code.trim())) { setError(locale === "en-US" ? "Enter the 6-digit code." : "Escribe el código de 6 dígitos."); return; }
    setBusy(true);
    confirmKey.current ??= crypto.randomUUID();
    try {
      const response = await fetch("/api/v1/settings/phone/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": confirmKey.current },
        body: JSON.stringify({ code: code.trim() }),
      });
      const result = await response.json().catch(() => null);
      // Every answer, right or wrong, used this key up; the next try is a new request.
      confirmKey.current = null;
      if (response.status === 422 && result?.code === "VERIFICATION_CODE_WRONG") {
        setError(text.wrongCode(Number(result.attemptsLeft ?? 0)));
        return;
      }
      if (!response.ok) { setError(locale === "en-US" && typeof result?.error === "string" ? result.error : text.failed); return; }
      setNotice(text.saved);
      setView("verified");
      // The SMS boxes below become available now that there is a confirmed number.
      router.refresh();
    } catch {
      confirmKey.current = null;
      setError(text.failed);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setError(undefined);
    setNotice(undefined);
    setBusy(true);
    try {
      const response = await fetch("/api/v1/settings/phone", { method: "DELETE" });
      if (!response.ok) { setError(text.failed); return; }
      setNumber("");
      setAgreed(false);
      setView("add");
      router.refresh();
    } catch {
      setError(text.failed);
    } finally {
      setBusy(false);
    }
  }

  if (view === "hidden") return null;

  return (
    <div className="rounded-lg border bg-muted/30 p-4" data-testid="phone-number-control">
      <div className="flex items-start gap-3">
        <MessageSquareText aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1">
            <p className="text-sm font-medium leading-5">{text.title}</p>
            <p className="text-sm leading-5 text-muted-foreground">
              {view === "add" ? text.addIntro
                : view === "confirm" ? text.codeIntro(last4)
                  : view === "paused" ? text.paused(last4) : text.verified(last4)}
            </p>
          </div>

          {view === "add" ? (
            <div className="space-y-3">
              <div className="grid gap-1.5 sm:max-w-xs">
                <Label htmlFor={`${ids}-number`}>{text.number}</Label>
                <Input id={`${ids}-number`} type="tel" inputMode="tel" autoComplete="tel" value={number}
                  aria-describedby={`${ids}-number-hint`} disabled={disabled || busy}
                  onChange={(event) => setNumber(event.target.value)} />
                <p id={`${ids}-number-hint`} className="text-xs text-muted-foreground">{text.numberHint}</p>
              </div>
              <label className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={agreed}
                  disabled={disabled || busy} onChange={(event) => setAgreed(event.target.checked)} />
                <span>{text.consent}</span>
              </label>
              <Button type="button" size="sm" disabled={disabled || busy} onClick={sendCode}>
                {busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
                {text.sendCode}
              </Button>
            </div>
          ) : null}

          {view === "confirm" ? (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="grid gap-1.5">
                <Label htmlFor={`${ids}-code`}>{text.code}</Label>
                <Input id={`${ids}-code`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="w-32 tracking-widest"
                  value={code} disabled={disabled || busy} onChange={(event) => setCode(event.target.value.replace(/[^0-9]/g, ""))} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={disabled || busy} onClick={confirm}>
                  {busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
                  {text.verify}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setError(undefined); setView("add"); }}>
                  {text.differentNumber}
                </Button>
              </div>
            </div>
          ) : null}

          {view === "verified" || view === "paused" ? (
            <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={remove}>
              {busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
              {text.remove}
            </Button>
          ) : null}

          {error ? <p role="status" className="text-sm leading-5 text-destructive">{error}</p> : null}
          {notice && !error ? <p role="status" className="text-sm leading-5 text-muted-foreground">{notice}</p> : null}
        </div>
      </div>
    </div>
  );
}
