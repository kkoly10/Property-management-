import { NextResponse } from "next/server";
import { getOrganizationContext } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";
import { createClient } from "@/lib/supabase/server";
import { setOwnerApprovalLimitSchema } from "@/lib/validation/maintenance";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

/** Set or remove the amount above which a repair waits for the owner's approval. */
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return reply({ error: "Return to this workspace to change the approval limit." }, 403);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  const parsed = setOwnerApprovalLimitSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
    return reply({ error: "Enter an amount of zero or more, or leave it empty for no limit." }, 400);
  }
  const input = parsed.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== input.organizationId) {
    return reply({ error: "Open settings in the active workspace and try again." }, 409);
  }
  const client = await createClient();
  const { data, error } = await client.rpc("set_owner_approval_limit", {
    p_organization_id: input.organizationId, p_threshold_minor: input.thresholdMinor,
    p_expected_version: input.expectedVersion, p_idempotency_key: idempotencyKey,
  });
  if (!error && data) return reply(data);
  const code = error?.message ?? "";
  if (code.includes("ORGANIZATION_SCOPE_DENIED")) return reply({ error: "Only workspace admins can change the approval limit." }, 403);
  if (code.includes("VERSION_CONFLICT")) return reply({ error: "Workspace settings changed since you opened this page. Refresh and try again." }, 409);
  if (code.includes("IDEMPOTENCY_CONFLICT")) return reply({ error: "This retry does not match the saved change. Refresh to see it." }, 409);
  if (code.includes("INVALID_OWNER_APPROVAL_LIMIT")) return reply({ error: "Enter an amount of zero or more, or leave it empty for no limit." }, 422);
  return reply({ error: "The approval limit could not be saved. Try again." }, 503);
}
