import { NextResponse } from "next/server";
import { z } from "zod";
import { getTenancyRenewalDocumentPage } from "@/lib/data/tenancy-renewal";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { renewalDocumentOptions, renewalExpectedActorHeader } from "@/lib/validation/tenancy-renewal";

const querySchema = renewalDocumentOptions.extend({ organizationId: z.uuid() }).strict();
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const unavailable = () => reply({ error: "Renewal PDFs could not be loaded. Try again." }, 503);

export async function GET(request: Request, { params }: { params: Promise<{ tenancyId: string }> }) {
  const tenancyId = z.uuid().safeParse((await params).tenancyId);
  const actor = z.uuid().safeParse(request.headers.get(renewalExpectedActorHeader));
  const input = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!tenancyId.success) return reply({ error: "Tenancy unavailable." }, 404);
  if (!actor.success || !input.success) return reply({ error: "Reopen the renewal before browsing PDFs." }, 400);

  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return unavailable();
    if (context.state !== "active" || context.active.organizationId !== input.data.organizationId) {
      return reply({ error: "Select the original workspace and reopen this tenancy." }, 409);
    }
    const supabase = await createClient();
    const { data: auth, error } = await supabase.auth.getUser();
    if (error?.name === "AuthRetryableFetchError") return unavailable();
    if (error || auth.user?.id !== actor.data) return reply({ error: "Sign in as the original operator." }, 401);
    const result = await getTenancyRenewalDocumentPage(supabase, context.active.organizationId, tenancyId.data, input.data);
    if (result.mode === "forbidden") return reply({ error: "Tenancy unavailable." }, 404);
    return result.mode === "ready" ? reply(result.page) : unavailable();
  } catch {
    return unavailable();
  }
}
