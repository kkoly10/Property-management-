import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { setLateFeeRuleSchema } from "@/lib/validation/tenancy-charges";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** Turn the automatic late fee on, change it, or turn it off for one tenancy. */
export async function POST(request: Request, { params }: { params: Promise<{ tenancyId: string }> }) {
  const { tenancyId } = await params;
  if (!z.uuid().safeParse(tenancyId).success) return errorResponse("That tenancy was not found.", 404);
  const parsed = setLateFeeRuleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the late fee.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to change the late fee.", 401);

  const rule = parsed.data;
  const { data, error } = await supabase.rpc("set_tenancy_late_fee_rule", {
    p_organization_id: rule.organizationId,
    p_tenancy_id: tenancyId,
    p_kind: rule.kind,
    p_amount_minor: rule.amountMinor,
    p_percent_bps: rule.percentBps,
    p_grace_days: rule.graceDays,
    p_acknowledged: rule.acknowledged,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("You do not have finance access for this property.", 403);
    if (code.includes("TENANCY_NOT_FOUND")) return errorResponse("That tenancy was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This is already being saved. Refresh in a moment.", 409);
    if (code.includes("LATE_FEE_ACKNOWLEDGEMENT_REQUIRED")) return errorResponse("Confirm the fee follows your lease and local law.", 422);
    if (code.includes("INVALID_LATE_FEE_AMOUNT")) return errorResponse("A flat late fee is between $1 and $1,000.", 422);
    if (code.includes("INVALID_LATE_FEE_PERCENT")) return errorResponse("A percentage late fee is between 0.01% and 20%.", 422);
    if (code.includes("INVALID_LATE_FEE_GRACE_DAYS")) return errorResponse("Grace days are between 0 and 30.", 422);
    if (code.includes("TENANCY_NOT_CHARGEABLE")) return errorResponse("Late fees can be set only on a current or upcoming tenancy.", 422);
    return errorResponse("The late fee could not be saved.", 422);
  }
  return NextResponse.json(data);
}
