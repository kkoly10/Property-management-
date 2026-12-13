import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import net from "node:net";
import { isAbsolute } from "node:path";

const mailbox = process.env.CRECY_OPERATOR_SIGNUP_MAILBOX;
const appOrigin = "http://127.0.0.1:3200";
const fakeKey = "local-operator-signup-capture";
const apiOrigin = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
if (!mailbox || !isAbsolute(mailbox) || process.env.RESEND_API_KEY !== fakeKey
  || process.env.CRECY_DEPLOYMENT_ENV !== "test" || process.env.NEXT_PUBLIC_SITE_URL !== appOrigin
  || apiOrigin.hostname !== "127.0.0.1" || apiOrigin.protocol !== "http:"
  || apiOrigin.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
  throw new Error("Signup mail capture requires its disposable local app, Auth and test key.");
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [target, second] = Array.isArray(args[0]) ? args[0] : args;
  const host = typeof target === "number" && typeof second === "string" ? second : target?.host ?? target?.hostname;
  if (host != null && !["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"].includes(host)) {
    throw new Error("The local operator signup app cannot open non-loopback sockets.");
  }
  return connect.apply(this, args);
};

const localFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const address = new URL(input instanceof Request ? input.url : String(input));
  if (address.origin === apiOrigin.origin || address.origin === appOrigin) return localFetch(input, init);
  if (address.href !== "https://api.resend.com/emails") throw new Error("Unexpected fetch in the local signup fixture.");
  const request = new Request(input, init);
  const message = await request.json();
  const recipient = message.to?.[0];
  if (request.method !== "POST" || request.headers.get("authorization") !== `Bearer ${fakeKey}`
    || message.to?.length !== 1 || typeof recipient !== "string"
    || !/^operator-signup-[a-f0-9-]{36}@example\.test$/.test(recipient)
    || typeof message.subject !== "string" || typeof message.text !== "string" || typeof message.html !== "string"
    || !Array.isArray(message.tags) || !message.tags.some((tag) => tag.name === "auth_action" && tag.value === "signup")) {
    throw new Error("Unexpected recipient or payload reached the local signup mailbox.");
  }
  const rawLink = message.text.match(/^Confirmar mi correo: (\S+)$/m)?.[1];
  if (!rawLink) throw new Error("The rendered Spanish signup email had no confirmation link.");
  const link = new URL(rawLink);
  if (link.origin !== appOrigin || link.pathname !== "/auth/confirm") {
    throw new Error("The rendered signup link did not use the exact local app origin.");
  }
  const htmlLinkMatches = message.html.includes(`href="${rawLink.replaceAll("&", "&amp;")}"`)
    && message.html.includes(">Confirmar mi correo</a>");
  appendFileSync(mailbox, `${JSON.stringify({ recipient, subject: message.subject, rawLink, htmlLinkMatches })}\n`, { mode: 0o600 });
  return Response.json({ id: randomUUID() });
};
