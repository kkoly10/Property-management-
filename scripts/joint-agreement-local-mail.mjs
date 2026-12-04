import { appendFileSync } from "node:fs";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";

const capture = process.env.CRECY_JOINT_AGREEMENT_MAILBOX;
if (!capture || !isAbsolute(capture) || process.env.RESEND_API_KEY !== "local-joint-agreement-capture") {
  throw new Error("Local joint-agreement capture requires its disposable mailbox and test key.");
}

// Block non-loopback sockets even if the production sender changes transport.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [target, second] = Array.isArray(args[0]) ? args[0] : args;
  const host = typeof target === "number" && typeof second === "string" ? second : target?.host ?? target?.hostname;
  if (host != null && !["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"].includes(host)) {
    throw new Error("The local joint-agreement app cannot use non-loopback sockets.");
  }
  return connect.apply(this, args);
};

const localFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const address = input instanceof Request ? input.url : String(input);
  if (address !== "https://api.resend.com/emails") return localFetch(input, init);
  const request = new Request(input, init);
  const message = await request.json();
  const recipient = message.to?.[0];
  if (request.method !== "POST" || request.headers.get("authorization") !== "Bearer local-joint-agreement-capture"
    || message.to?.length !== 1 || typeof recipient !== "string"
    || !/^joint-first-time-[a-f0-9]{8}-(first-time-renter|additional-renter)@example\.test$/.test(recipient)
    || typeof message.text !== "string") {
    throw new Error("Unexpected recipient or payload reached the local fixture mailbox.");
  }
  appendFileSync(capture, JSON.stringify({ recipient, text: message.text }) + "\n", { mode: 0o600 });
  return Response.json({ id: randomUUID() });
};
