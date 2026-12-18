import { NextResponse } from "next/server";
import { z } from "zod";
import { idempotencyKeySchema } from "@/lib/validation/record-edits";

/** Shared HTTP plumbing for the resident/property/unit edit routes. */

export function editResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "cache-control": "private, no-store" } });
}

export function editError(message: string, status: number, code?: string) {
  return editResponse(code ? { error: message, code } : { error: message }, status);
}

export function readIdempotencyKey(request: Request) {
  const parsed = idempotencyKeySchema.safeParse(request.headers.get("idempotency-key") ?? "");
  return parsed.success ? parsed.data : null;
}

export function readOrganizationId(request: Request) {
  const parsed = z.uuid().safeParse(new URL(request.url).searchParams.get("organizationId"));
  return parsed.success ? parsed.data : null;
}

type DatabaseError = { code?: string; message?: string } | null;

/** A missing function or column means the edit migration is not applied to this database yet. */
export function editsUnavailable(error: DatabaseError) {
  return error?.code === "42883" || error?.code === "42703" || error?.code === "PGRST202" || error?.code === "PGRST204";
}

export type EditErrorCopy = {
  notFound: string;
  denied: string;
  version: string;
  failed: string;
  /** Business refusals specific to one record type, matched by sentinel. */
  rules?: ReadonlyArray<{ sentinel: string; status: number; message: string }>;
};

/** Map a command's UPPER_SNAKE refusal onto an HTTP answer the edit form shows verbatim. */
export function mapEditError(error: DatabaseError, copy: EditErrorCopy) {
  const code = error?.message ?? "";
  if (code.includes("AUTHENTICATION_REQUIRED")) return editError("Sign in to edit this record.", 401);
  if (code.includes("SCOPE_DENIED")) return editError(copy.denied, 403);
  if (code.includes("NOT_FOUND")) return editError(copy.notFound, 404);
  if (code.includes("VERSION_CONFLICT")) return editError(copy.version, 409, "VERSION_CONFLICT");
  if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) {
    return editError("That save is already being processed. Reload the details before trying again.", 409, "IN_PROGRESS");
  }
  for (const rule of copy.rules ?? []) {
    if (code.includes(rule.sentinel)) return editError(rule.message, rule.status, rule.sentinel);
  }
  if (editsUnavailable(error)) return editError("Editing is not available on this Crecy database yet.", 503);
  return editError(copy.failed, 422);
}
