import { NextResponse } from "next/server";
import { getExistingLeaseOptionsPage } from "@/lib/data/leasing";
import { getOrganizationContext } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";
import { createClient } from "@/lib/supabase/server";
import { existingLeaseOptionsRequestSchema } from "@/lib/validation/existing-lease-options";

function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return reply({ error: "Open lease recording in this workspace." }, 403);

  const parsed = existingLeaseOptionsRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Check the lease options and try again." }, 400);
  const { organizationId, expectedActorId, ...input } = parsed.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== organizationId) {
    return reply({ error: "Open lease recording in the selected workspace." }, 409);
  }
  if (context.active.customerPath === "self_managing") {
    return reply({ error: "These lease options are unavailable." }, 403);
  }
  if (expectedActorId) {
    try {
      const { data, error } = await (await createClient()).auth.getUser();
      if (error || data.user?.id !== expectedActorId) return reply({ error: "Sign in again to recover your saved lease draft." }, 409);
    } catch {
      return reply({ error: "The saved lease draft could not be verified." }, 503);
    }
  }

  const result = await getExistingLeaseOptionsPage(context.active.organizationId, input);
  if (result.mode === "ready") return reply(result);
  if (result.mode === "forbidden") return reply({ error: "These lease options are unavailable." }, 403);
  return reply({ error: "Lease options could not be loaded.", requestId: result.mode === "error" ? result.requestId : undefined }, 503);
}
