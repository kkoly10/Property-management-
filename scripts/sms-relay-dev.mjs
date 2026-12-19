// A stand-in SMS relay for local development. It speaks the relay contract the app uses
// (src/lib/notifications/sms.ts) and sends nothing: each message is appended to a JSON-lines file so a
// developer can read the code or the text that would have gone out.
//
//   node scripts/sms-relay-dev.mjs <output.jsonl> [port]
//
// It reads CRECY_SMS_RELAY_SECRET from the environment or from .env.local. Point
// CRECY_SMS_RELAY_URL at http://127.0.0.1:<port>/sms. Never use this in production.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";

const [output, port = "3198"] = process.argv.slice(2);
const fromFile = existsSync(".env.local")
  ? /^CRECY_SMS_RELAY_SECRET=(.*)$/m.exec(readFileSync(".env.local", "utf8"))?.[1]?.trim() : undefined;
const secret = process.env.CRECY_SMS_RELAY_SECRET ?? fromFile ?? "";
if (!output || secret.length < 16) {
  console.error("usage: node scripts/sms-relay-dev.mjs <output.jsonl> [port]  (needs CRECY_SMS_RELAY_SECRET)");
  process.exit(2);
}

const authorized = (header) => {
  const presented = Buffer.from((header ?? "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(secret);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
};

createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/sms") { response.writeHead(404).end(); return; }
  if (!authorized(request.headers.authorization)) { response.writeHead(401).end(); return; }
  let body = "";
  request.on("data", (chunk) => { body += chunk; if (body.length > 10_000) request.destroy(); });
  request.on("end", () => {
    let message;
    try { message = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
    if (typeof message.to !== "string" || typeof message.body !== "string") { response.writeHead(422).end(); return; }
    const messageId = `dev-sms-${randomUUID()}`;
    appendFileSync(output, `${JSON.stringify({ at: new Date().toISOString(), messageId, ...message })}\n`);
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ messageId }));
  });
}).listen(Number(port), "127.0.0.1", () => console.log(`dev SMS relay on http://127.0.0.1:${port}/sms`));
