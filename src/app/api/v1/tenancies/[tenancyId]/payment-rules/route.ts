import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { setTenancyPaymentRulesSchema } from "@/lib/validation/tenancy-charges";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** Turn online payments or partial payments off (or back on) for one tenancy. */
export async function POST(request: Request, { params }: { params: Promise<{ tenancyId: string }> }) {
  const { tenancyId } = await params;
  if (!z.uuid().safeParse(tenancyId).success) return errorResponse("That tenancy was not found.", 404);
  const parsed = setTenancyPaymentRulesSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the payment rules.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to change payment rules.", 401);

  const { data, error } = await supabase.rpc("set_tenancy_payment_rules", {
    p_organization_id: parsed.data.organizationId,
    p_tenancy_id: tenancyId,
    p_online_payments_allowed: parsed.data.onlinePaymentsAllowed,
    p_partial_payments_allowed: parsed.data.partialPaymentsAllowed,
    p_reason: parsed.data.reason,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("You do not have finance access for this property.", 403);
    if (code.includes("TENANCY_NOT_FOUND")) return errorResponse("That tenancy was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This change is already being saved. Refresh in a moment.", 409);
    if (code.includes("INVALID_PAYMENT_RULES")) return errorResponse("Choose the rules and say why.", 422);
    return errorResponse("The payment rules could not be saved.", 422);
  }
  return NextResponse.json(data, { status: 200 });
}
