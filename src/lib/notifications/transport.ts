import "server-only";
import type { RenderedNotification } from "./templates";
import { readProviderMessageId } from "./provider-receipt";
import { NOTIFICATION_RELAY_TIMEOUT_MS } from "@/lib/runtime/budget";

/**
 * Outbound transport for transactional notifications.
 *
 * Crecy does not embed a mail vendor. The operator points CRECY_NOTIFICATION_RELAY_URL at their own
 * sending service; the worker POSTs a rendered message and reads back a provider message id. Nothing
 * here invents a provider identifier — `providerCode` is the neutral "relay", and the real vendor id
 * (if any) is whatever the relay returns. With no relay configured the worker reports "not configured"
 * rather than pretending a message was delivered.
 */
export type TransportSuccess = { ok: true; providerCode: string; providerMessageId: string };
export type TransportFailure = { ok: false; errorCode: string; retryable: boolean };
export type TransportResult = TransportSuccess | TransportFailure;

export type OutboundMessage = {
  notificationJobId: string;
  channel: string;
  to: string;
  locale: string;
  templateCode: string;
  rendered: RenderedNotification;
  /** Resolved by the worker when the template alone cannot identify the recipient's brand. */
  audience?: "operator" | "resident" | "owner" | null;
  /**
   * Where this recipient manages their email preferences — a DIFFERENT question from which brand the
   * message comes from, and the two had been conflated.
   *
   * A vendor contact's document mail is sent under the neutral Crecy identity, because Crecy Vendor is
   * a reserved surface with nothing behind it (FD-037) and inventing a brand would advertise a product
   * that does not exist. But `audience: "operator"` was then also used to pick the preference link, so
   * the footer offered a vendor "Manage email preferences" pointing at the operator console they have
   * no account on — the same defect as the portal button, one layer down.
   *
   * `"none"` means this recipient has no preference surface: withhold the List-Unsubscribe header and
   * the footer link. Absent means "not resolved", and the relay falls back to its existing mapping.
   */
  preferenceAudience?: "operator" | "resident" | "owner" | "none" | null;
};

export type NotificationTransport = {
  readonly providerCode: string;
  send(message: OutboundMessage): Promise<TransportResult>;
};

export function getNotificationRelayConfig(): { url: string; secret: string } | null {
  const url = process.env.CRECY_NOTIFICATION_RELAY_URL;
  const secret = process.env.CRECY_NOTIFICATION_RELAY_SECRET;
  if (!url || url.includes("replace_") || !/^https:\/\//i.test(url)) return null;
  if (!secret || secret.includes("replace_") || secret.length < 16) return null;
  return { url, secret };
}

/**
 * Retryable means "a later identical attempt could succeed", which turns on WHOSE fault the status is.
 *
 * The distinction matters more than it looks: a non-retryable verdict dead-letters the job, and there
 * is no command to revive a dead letter. So a status that actually reflects OUR configuration must
 * never be non-retryable — otherwise one wrong relay secret (401) or one stale relay URL (404) would
 * permanently destroy every message in the queue while the operator was still fixing the setting.
 *
 *   * 401 / 403 / 404 / 407 / 408 / 429 and every 5xx — our credential, our endpoint, or the relay's
 *     own state. Retry behind the backoff; they resolve when the operator or the relay recovers.
 *   * every other 4xx (400, 413, 422, ...) — the relay is rejecting THIS message: bad address,
 *     oversized payload, unknown template. Retrying an identical request cannot fix it.
 */
export function classifyRelayStatus(status: number): TransportFailure {
  const configurationOrTransient = status === 401 || status === 403 || status === 404
    || status === 407 || status === 408 || status === 429 || status >= 500;
  return { ok: false, errorCode: `RELAY_HTTP_${status}`, retryable: configurationOrTransient };
}

export function getNotificationTransport(): NotificationTransport | null {
  const config = getNotificationRelayConfig();
  if (!config) return null;
  return {
    providerCode: "relay",
    async send(message: OutboundMessage): Promise<TransportResult> {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), NOTIFICATION_RELAY_TIMEOUT_MS);
      try {
        const response = await fetch(config.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.secret}`,
            "idempotency-key": message.notificationJobId,
          },
          body: JSON.stringify({
            notificationJobId: message.notificationJobId,
            channel: message.channel,
            to: message.to,
            locale: message.locale,
            templateCode: message.templateCode,
            ...(message.audience ? { audience: message.audience } : {}),
            ...(message.preferenceAudience ? { preferenceAudience: message.preferenceAudience } : {}),
            subject: message.rendered.subject,
            body: message.rendered.body,
            // The structured half of the message. `subject` + `body` remain the required wire fields,
            // so a relay that does not understand these still sends a complete plain-text email —
            // which is what keeps this contract safe to evolve while jobs are already queued.
            ...(message.rendered.preheader ? { preheader: message.rendered.preheader } : {}),
            ...(message.rendered.paragraphs?.length ? { paragraphs: message.rendered.paragraphs } : {}),
            ...(message.rendered.heading ? { heading: message.rendered.heading } : {}),
            ...(message.rendered.ctaLabel ? { ctaLabel: message.rendered.ctaLabel } : {}),
            ...(message.rendered.ctaUrl ? { ctaUrl: message.rendered.ctaUrl } : {}),
            ...(message.rendered.details?.length ? { details: message.rendered.details } : {}),
            ...(message.rendered.securityNote ? { securityNote: message.rendered.securityNote } : {}),
            ...(message.rendered.language ? { language: message.rendered.language } : {}),
          }),
          signal: controller.signal,
        });
        if (!response.ok) return classifyRelayStatus(response.status);
        const receipt = (await response.json().catch(() => null)) as { messageId?: unknown } | null;
        const messageId = readProviderMessageId(receipt?.messageId);
        if (!messageId) {
          return { ok: false, errorCode: controller.signal.aborted ? "RELAY_TIMEOUT" : "RELAY_RECEIPT_MISSING", retryable: true };
        }
        return { ok: true, providerCode: "relay", providerMessageId: messageId };
      } catch (error) {
        const aborted = error instanceof Error && error.name === "AbortError";
        return { ok: false, errorCode: aborted ? "RELAY_TIMEOUT" : "RELAY_UNREACHABLE", retryable: true };
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
