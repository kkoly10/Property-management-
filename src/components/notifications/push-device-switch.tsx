"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BellOff, BellRing, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

type DeviceState = "checking" | "hidden" | "unsupported" | "install-first" | "blocked" | "off" | "on";

const copy = {
  "en-US": {
    title: "Notifications on this device",
    on: "On. This device gets an alert for every category checked under Push.",
    off: "Get an alert on this device when there is news about your payments, repairs, messages or documents.",
    blocked: "Notifications are blocked for this site in your browser settings. Allow them there, then come back.",
    installFirst: "On iPhone and iPad, add this app to your Home Screen first: tap Share, then Add to Home Screen, and open it from there.",
    unsupported: "This browser cannot show notifications. Email still reaches you.",
    turnOn: "Turn on",
    turnOff: "Turn off",
    failed: "That did not work. Try again.",
    denied: "Notifications were not allowed, so nothing changed.",
  },
  "es-MX": {
    title: "Notificaciones en este dispositivo",
    on: "Activadas. Este dispositivo recibe un aviso por cada categoría marcada en Notificación push.",
    off: "Recibe un aviso en este dispositivo cuando haya novedades de tus pagos, reparaciones, mensajes o documentos.",
    blocked: "Las notificaciones están bloqueadas para este sitio en la configuración del navegador. Permítelas ahí y vuelve.",
    installFirst: "En iPhone y iPad, primero agrega esta app a tu pantalla de inicio: toca Compartir, luego Agregar a inicio, y ábrela desde ahí.",
    unsupported: "Este navegador no puede mostrar notificaciones. El correo te sigue llegando.",
    turnOn: "Activar",
    turnOff: "Desactivar",
    failed: "No funcionó. Inténtalo de nuevo.",
    denied: "No se permitieron las notificaciones, así que nada cambió.",
  },
} satisfies Record<AuthEntryLocale, Record<string, string>>;

function keyBytes(base64url: string) {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array) {
  if (!a || a.byteLength !== b.byteLength) return false;
  const view = new Uint8Array(a);
  return view.every((byte, index) => byte === b[index]);
}

/** A name the person will recognize in an audit trail: the kind of device, never the full user agent. */
function deviceLabel() {
  const agent = navigator.userAgent;
  if (/iPhone/.test(agent)) return "iPhone";
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(agent)) return "Android device";
  if (/Macintosh/.test(agent)) return "Mac";
  if (/Windows/.test(agent)) return "Windows computer";
  return "Browser";
}

function isAppleMobile() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

/**
 * Turns push on or off for this browser only. The Push column in the preferences matrix says which
 * categories alert; this says whether this device is one of the places they go.
 */
export function PushDeviceSwitch({ locale = "en-US", disabled = false }: { locale?: AuthEntryLocale; disabled?: boolean }) {
  const text = copy[locale];
  const router = useRouter();
  const [state, setState] = useState<DeviceState>("checking");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const publicKey = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    const registration = supported ? await navigator.serviceWorker.getRegistration("/").catch(() => undefined) : undefined;
    const subscription = await registration?.pushManager.getSubscription().catch(() => null);
    const response = await fetch("/api/v1/push-subscriptions/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subscription?.endpoint ?? null }),
    }).catch(() => null);
    const result = response?.ok ? await response.json().catch(() => null) : null;
    // No VAPID key on this deployment: push is not offered, so nothing is shown.
    if (!result || typeof result.publicKey !== "string") { setState("hidden"); return; }
    publicKey.current = result.publicKey;
    if (!supported) {
      setState(isAppleMobile() && !isStandalone() ? "install-first" : "unsupported");
      return;
    }
    if (Notification.permission === "denied") { setState("blocked"); return; }
    setState(result.thisDevice === true ? "on" : "off");
  }, []);

  useEffect(() => {
    // Reading the browser's push state is the external system this effect synchronizes with.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  async function turnOn() {
    if (!publicKey.current) return;
    setBusy(true);
    setError(undefined);
    try {
      // First, inside the tap: Safari only shows the permission prompt for a direct user action.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "off");
        if (permission !== "denied") setError(text.denied);
        return;
      }
      const registration = await navigator.serviceWorker.register("/push-sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const key = keyBytes(publicKey.current);
      let subscription = await registration.pushManager.getSubscription();
      // A subscription made under an older server key cannot receive anything signed with the new one.
      if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
        await subscription.unsubscribe();
        subscription = null;
      }
      subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const details = subscription.toJSON();
      const response = await fetch("/api/v1/push-subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ endpoint: details.endpoint, keys: details.keys, deviceLabel: deviceLabel() }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        setError(locale === "en-US" && typeof result?.error === "string" ? result.error : text.failed);
        return;
      }
      setState("on");
      // Turning a device on may have checked the Push boxes; show them.
      router.refresh();
    } catch {
      setError(text.failed);
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setError(undefined);
    try {
      const registration = await navigator.serviceWorker.getRegistration("/");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        const response = await fetch("/api/v1/push-subscriptions", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        if (!response.ok) { setError(text.failed); return; }
        await subscription.unsubscribe().catch(() => undefined);
      }
      setState("off");
    } catch {
      setError(text.failed);
    } finally {
      setBusy(false);
    }
  }

  if (state === "checking" || state === "hidden") return null;

  const on = state === "on";
  const message = {
    on: text.on, off: text.off, blocked: text.blocked, "install-first": text.installFirst, unsupported: text.unsupported,
  }[state];
  const Icon = on ? BellRing : BellOff;

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between" data-testid="push-device-switch">
      <div className="flex min-w-0 items-start gap-3">
        <Icon aria-hidden="true" className={on ? "mt-0.5 size-4 shrink-0 text-primary" : "mt-0.5 size-4 shrink-0 text-muted-foreground"} />
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium leading-5">{text.title}</p>
          <p className="text-sm leading-5 text-muted-foreground">{message}</p>
          {error ? <p role="status" className="text-sm leading-5 text-destructive">{error}</p> : null}
        </div>
      </div>
      {state === "on" || state === "off" ? (
        <Button
          type="button"
          size="sm"
          variant={on ? "outline" : "default"}
          className="shrink-0 self-start sm:self-center"
          disabled={disabled || busy}
          onClick={on ? turnOff : turnOn}
        >
          {busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : null}
          {on ? text.turnOff : text.turnOn}
        </Button>
      ) : null}
    </div>
  );
}
