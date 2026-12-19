import { createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encryptPushPayload, fromBase64Url, isPushServiceEndpoint, toBase64Url, vapidAuthorization } from "./web-push";

// RFC 8291 Appendix A, joined from the published text.
const rfc = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

describe("web push", () => {
  it("encrypts the RFC 8291 example byte for byte", () => {
    const body = encryptPushPayload(fromBase64Url(rfc.plaintext), { p256dh: rfc.uaPublic, auth: rfc.auth },
      { asPrivateKey: fromBase64Url(rfc.asPrivate), salt: fromBase64Url(rfc.salt) });
    // Compared as bytes: the 86-byte header does not end on a base64 boundary, so the strings cannot be joined.
    expect(body.equals(Buffer.concat([fromBase64Url(rfc.header), fromBase64Url(rfc.ciphertext)]))).toBe(true);
    expect(body.length).toBe(144);
  });

  it("uses a fresh key and salt for every message", () => {
    const keys = { p256dh: rfc.uaPublic, auth: rfc.auth };
    const a = encryptPushPayload(Buffer.from("hello"), keys);
    const b = encryptPushPayload(Buffer.from("hello"), keys);
    expect(a.subarray(0, 16).equals(b.subarray(0, 16))).toBe(false);
    expect(a.subarray(21, 86).equals(b.subarray(21, 86))).toBe(false);
  });

  it("signs a VAPID token the push service can verify", () => {
    const publicKey = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
    const header = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", {
      publicKey, privateKey: rfc.asPrivate, subject: "https://app.crecyos.com",
    }, Date.UTC(2026, 11, 19));
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, head, claims, signature, k] = match!;
    expect(k).toBe(publicKey);
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      aud: "https://fcm.googleapis.com", exp: Date.UTC(2026, 11, 19) / 1000 + 43200, sub: "https://app.crecyos.com",
    });
    const raw = fromBase64Url(publicKey);
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: toBase64Url(raw.subarray(1, 33)), y: toBase64Url(raw.subarray(33)) }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, fromBase64Url(signature))).toBe(true);
  });

  it("only ever targets the browsers' push services", () => {
    expect(isPushServiceEndpoint("https://fcm.googleapis.com/fcm/send/abc123")).toBe(true);
    expect(isPushServiceEndpoint("https://web.push.apple.com/QGv6ra1nlYgDCS1FRnbzlw")).toBe(true);
    expect(isPushServiceEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(isPushServiceEndpoint("https://wns2-bl2p.notify.windows.com/w/?token=abc")).toBe(true);
    expect(isPushServiceEndpoint("https://fcm.googleapis.com.attacker.example/x")).toBe(false);
    expect(isPushServiceEndpoint("http://fcm.googleapis.com/fcm/send/abc123")).toBe(false);
    expect(isPushServiceEndpoint("https://fcm.googleapis.com:8443/fcm/send/abc123")).toBe(false);
    expect(isPushServiceEndpoint("https://user:pw@fcm.googleapis.com/fcm/send/abc123")).toBe(false);
    expect(isPushServiceEndpoint("https://169.254.169.254/latest/meta-data/xx")).toBe(false);
  });
});
