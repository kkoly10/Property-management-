import type { Request } from "@playwright/test";

export async function submittedNextActionFields(request: Request) {
  const body = request.postDataBuffer();
  if (!body) throw new Error("The Next Server Action did not send a form body.");
  const parts = await new Response(Uint8Array.from(body), {
    headers: { "Content-Type": request.headers()["content-type"] },
  }).formData();
  // React Flight's root entry points to the multipart fields for the single FormData argument.
  const envelope = parts.get("0");
  const args: unknown = typeof envelope === "string" ? JSON.parse(envelope) : null;
  const reference = Array.isArray(args) && args.length === 1 && typeof args[0] === "string"
    ? /^\$K([0-9a-f]+)$/.exec(args[0]) : null;
  if (!reference) throw new Error("Expected one encoded FormData argument for the Server Action.");
  const prefix = `_${Number.parseInt(reference[1], 16)}_`;
  const fields = new Map<string, string>();
  for (const [name, value] of parts) {
    if (!name.startsWith(prefix)) continue;
    const field = name.slice(prefix.length);
    if (fields.has(field) || typeof value !== "string") throw new Error("Unexpected Server Action field encoding.");
    fields.set(field, value);
  }
  return Object.fromEntries(fields);
}
