import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { setDepositRuleSchema } from "@/lib/validation/move-out";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** How many days this property allows to return a deposit, and when that clock starts. */
export async function POST(request: Request, { params }: { params: Promise<{ propertyId: string }> }) {
  const { propertyId } = await params;
  if (!z.uuid().safeParse(propertyId).success) return errorResponse("That property was not found.", 404);
  const parsed = setDepositRuleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the deposit rule.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to change the deposit rule.", 401);

  const { data, error } = await supabase.rpc("set_property_deposit_rule", {
    p_organization_id: parsed.data.organizationId,
    p_property_id: propertyId,
    p_return_days: parsed.data.returnDays,
    p_clock_start: parsed.data.clockStart,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("You cannot change this property's deposit rule.", 403);
    if (code.includes("PROPERTY_NOT_FOUND")) return errorResponse("That property was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This change is already being saved. Refresh in a moment.", 409);
    if (code.includes("INVALID_DEPOSIT")) return errorResponse("Use 1 to 90 days and choose when the clock starts.", 422);
    return errorResponse("The deposit rule could not be saved.", 422);
  }
  return NextResponse.json(data, { status: 200 });
}
