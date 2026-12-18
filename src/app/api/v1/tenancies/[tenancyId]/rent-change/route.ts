import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { changeTenancyRentSchema } from "@/lib/validation/tenancy-charges";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** Set a new rent for a month-to-month tenancy from one of its upcoming billing dates. */
export async function POST(request: Request, { params }: { params: Promise<{ tenancyId: string }> }) {
  const { tenancyId } = await params;
  if (!z.uuid().safeParse(tenancyId).success) return errorResponse("That tenancy was not found.", 404);
  const parsed = changeTenancyRentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the new rent.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to change the rent.", 401);

  const { data, error } = await supabase.rpc("change_tenancy_rent", {
    p_organization_id: parsed.data.organizationId,
    p_tenancy_id: tenancyId,
    p_new_amount_minor: parsed.data.newAmountMinor,
    p_effective_on: parsed.data.effectiveOn,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("You do not have finance access for this property.", 403);
    if (code.includes("TENANCY_NOT_FOUND")) return errorResponse("That tenancy was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This change is already being saved. Refresh in a moment.", 409);
    if (code.includes("WORKSPACE_NEW_WORK_UNAVAILABLE")) return errorResponse("This workspace is closing, so rent changes are paused.", 409);
    if (code.includes("RENT_CHANGE_STATE_CONFLICT")) return errorResponse("The planned rent has already started billing. Refresh to see the current rent.", 409);
    if (code.includes("RENT_CHANGE_REQUIRES_RENEWAL")) return errorResponse("This lease has a fixed term. Change the rent with a renewal.", 422);
    if (code.includes("RENT_CHANGE_DATE_NOT_BILLING_DATE")) return errorResponse("Pick one of the upcoming rent dates.", 422);
    if (code.includes("RENT_UNCHANGED")) return errorResponse("That is already the rent.", 422);
    if (code.includes("TENANCY_NOT_ACTIVE")) return errorResponse("Only an active tenancy's rent can be changed.", 422);
    if (code.includes("RENT_SCHEDULE_NOT_FOUND") || code.includes("RENT_CHANGE_UNSUPPORTED_SCHEDULE")) return errorResponse("This tenancy has no monthly rent schedule to change.", 422);
    return errorResponse("The rent could not be changed.", 422);
  }
  return NextResponse.json(data, { status: 200 });
}
