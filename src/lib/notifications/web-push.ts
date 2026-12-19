import "server-only";
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

/**
 * Web Push without a vendor SDK: RFC 8291 message encryption (aes128gcm) and RFC 8292 VAPID
 * authentication, on node:crypto. The encryption is checked byte for byte against RFC 8291 Appendix A.
 */

export type PushSubscriptionKeys = { endpoint: string; p256dh: string; auth: string };
export type VapidKeys = { publicKey: string; privateKey: string; subject: string };

const RECORD_SIZE = 4096;
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

export const fromBase64Url = (value: string) => Buffer.from(value.replace(/=+$/, ""), "base64url");
export const toBase64Url = (value: Buffer | Uint8Array) => Buffer.from(value).toString("base64url");

/** Only the browsers' push services, mirroring private.is_push_service_endpoint in the database. */
export function isPushServiceEndpoint(endpoint: string) {
  if (endpoint.length < 20 || endpoint.length > 1024 || /\s/.test(endpoint)) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && url.port === "" && !url.username && !url.password && PUSH_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Encrypts one push message for one subscription. `asPrivateKey` and `salt` exist for the RFC test
 * vector only; in normal use both are fresh for every message, which RFC 8291 requires.
 */
export function encryptPushPayload(
  plaintext: Buffer,
  subscription: { p256dh: string; auth: string },
  fixed?: { asPrivateKey: Buffer; salt: Buffer },
) {
  const uaPublic = fromBase64Url(subscription.p256dh);
  const authSecret = fromBase64Url(subscription.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) throw new Error("PUSH_KEYS_INVALID");
  // One record: the plaintext, the 0x02 last-record delimiter and the 16-byte tag must fit in it.
  if (plaintext.length + 1 + 16 > RECORD_SIZE) throw new Error("PUSH_PAYLOAD_TOO_LARGE");

  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.asPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);

  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([0x02])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, ciphertext]);
}

/** The VAPID Authorization header for one push service origin (RFC 8292), valid for twelve hours. */
export function vapidAuthorization(endpoint: string, vapid: VapidKeys, now = Date.now()) {
  const publicKey = fromBase64Url(vapid.publicKey);
  const privateKey = fromBase64Url(vapid.privateKey);
  if (publicKey.length !== 65 || publicKey[0] !== 0x04 || privateKey.length !== 32) throw new Error("VAPID_KEYS_INVALID");
  const key = createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: toBase64Url(privateKey), x: toBase64Url(publicKey.subarray(1, 33)), y: toBase64Url(publicKey.subarray(33)) },
    format: "jwk",
  });
  const encode = (value: object) => toBase64Url(Buffer.from(JSON.stringify(value)));
  const unsigned = `${encode({ typ: "JWT", alg: "ES256" })}.${encode({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 60 * 60,
    sub: vapid.subject,
  })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${vapid.publicKey.replace(/=+$/, "")}`;
}

export type PushSendOutcome =
  | { outcome: "delivered"; receipt: string }
  | { outcome: "gone"; status: number }
  | { outcome: "failed"; status: number | null; retryable: boolean };

/** Sends one encrypted message. 404 and 410 mean the browser has dropped this subscription. */
export async function sendPush(
  subscription: PushSubscriptionKeys,
  message: object,
  vapid: VapidKeys,
  options: { ttlSeconds?: number; urgency?: "normal" | "high"; timeoutMs?: number; topic?: string } = {},
): Promise<PushSendOutcome> {
  if (!isPushServiceEndpoint(subscription.endpoint)) return { outcome: "gone", status: 0 };
  let body: Buffer;
  try {
    body = encryptPushPayload(Buffer.from(JSON.stringify(message)), subscription);
  } catch {
    return { outcome: "gone", status: 0 };
  }
  try {
    const response = await fetch(subscription.endpoint, {
      method: "POST",
      headers: {
        authorization: vapidAuthorization(subscription.endpoint, vapid),
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(options.ttlSeconds ?? 24 * 60 * 60),
        urgency: options.urgency ?? "normal",
        ...(options.topic ? { topic: options.topic } : {}),
      },
      body: new Uint8Array(body),
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    if (response.status === 404 || response.status === 410) return { outcome: "gone", status: response.status };
    if (response.ok) {
      const location = response.headers.get("location") ?? "";
      return { outcome: "delivered", receipt: location.slice(0, 200) || `web-push:${response.status}` };
    }
    return { outcome: "failed", status: response.status, retryable: response.status === 429 || response.status >= 500 };
  } catch {
    return { outcome: "failed", status: null, retryable: true };
  }
}

/** The deployment's VAPID keys, or null when push is not configured here. */
export function getVapidKeys(): VapidKeys | null {
  const publicKey = process.env.CRECY_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.CRECY_VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.CRECY_VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject || !/^(mailto:|https:\/\/)/.test(subject)) return null;
  if (fromBase64Url(publicKey).length !== 65 || fromBase64Url(privateKey).length !== 32) return null;
  return { publicKey, privateKey, subject };
}
