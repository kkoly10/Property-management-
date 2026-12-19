import "server-only";
import { classifyRelayStatus, type TransportResult } from "@/lib/notifications/transport";
import { readProviderMessageId } from "@/lib/notifications/provider-receipt";
import type { RenderedNotification } from "@/lib/notifications/templates";

/**
 * Text messages leave through an operator-configured relay, the same contract shape as email: Crecy
 * POSTs `{ kind, to, body, locale, idempotencyKey }` with a bearer secret and reads back
 * `{ messageId }`. The relay owns the SMS vendor, the sending number and carrier registration; nothing
 * here names one. The relay reports STOP and START replies to /api/internal/sms/inbound.
 */
export type SmsRelayConfig = { url: string; secret: string };

/** The consent wording a person agrees to when adding a number. Change the date when the words change. */
export const SMS_CONSENT_VERSION = "sms-consent-2026-12-19";

export function getSmsRelayConfig(): SmsRelayConfig | null {
  const url = process.env.CRECY_SMS_RELAY_URL?.trim();
  const secret = process.env.CRECY_SMS_RELAY_SECRET?.trim();
  if (!url || url.includes("replace_") || !secret || secret.includes("replace_") || secret.length < 16) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  // https everywhere, except a relay on this same machine during development.
  const loopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) return null;
  return { url, secret };
}

export async function sendSms(
  config: SmsRelayConfig,
  message: { kind: "notification" | "verification"; to: string; body: string; locale: string; idempotencyKey: string },
  timeoutMs: number,
): Promise<TransportResult> {
  try {
    const response = await fetch(config.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.secret}`,
        "idempotency-key": message.idempotencyKey,
      },
      body: JSON.stringify(message),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return classifyRelayStatus(response.status);
    const receipt = (await response.json().catch(() => null)) as { messageId?: unknown } | null;
    const messageId = readProviderMessageId(receipt?.messageId);
    if (!messageId) return { ok: false, errorCode: "RELAY_RECEIPT_MISSING", retryable: true };
    return { ok: true, providerCode: "sms_relay", providerMessageId: messageId };
  } catch (error) {
    const aborted = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, errorCode: aborted ? "RELAY_TIMEOUT" : "RELAY_UNREACHABLE", retryable: true };
  }
}

const OPT_OUT = { en: "Reply STOP to opt out.", es: "Responde STOP para dejar de recibirlos." } as const;

/**
 * One text: the brand, the email's subject, its link, and how to stop. Kept to two SMS segments at most,
 * so a long subject is shortened rather than split into a third billable part.
 */
export function smsBodyFor(rendered: Pick<RenderedNotification, "subject" | "ctaUrl">, locale: string) {
  const language = locale.toLowerCase().startsWith("es") ? "es" : "en";
  const link = rendered.ctaUrl && /^https:\/\//.test(rendered.ctaUrl) ? ` ${rendered.ctaUrl}` : "";
  const tail = `${link} ${OPT_OUT[language]}`;
  const room = 300 - "Crecy: ".length - tail.length;
  const words = rendered.subject.replace(/\s+/g, " ").trim();
  // A subject is written without a full stop; a text runs on into the link and STOP line without one.
  const subject = /[.!?…]$/.test(words) ? words : `${words}.`;
  const clipped = subject.length > room ? `${subject.slice(0, Math.max(0, room - 1)).trimEnd()}…` : subject;
  return `Crecy: ${clipped}${tail}`;
}

export function verificationSmsBody(code: string, locale: string) {
  return locale.toLowerCase().startsWith("es")
    ? `Crecy: tu código es ${code}. Vence en 10 minutos. Si no lo pediste, ignora este mensaje.`
    : `Crecy: your code is ${code}. It expires in 10 minutes. If you did not ask for it, ignore this text.`;
}
