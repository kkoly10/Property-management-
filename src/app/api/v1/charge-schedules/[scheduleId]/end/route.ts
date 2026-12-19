import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { endRecurringChargeSchema } from "@/lib/validation/tenancy-charges";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** Stop a monthly charge other than rent. What was already billed stays on the account. */
export async function POST(request: Request, { params }: { params: Promise<{ scheduleId: string }> }) {
  const { scheduleId } = await params;
  if (!z.uuid().safeParse(scheduleId).success) return errorResponse("That monthly charge was not found.", 404);
  const parsed = endRecurringChargeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("Refresh the page and try again.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to end a monthly charge.", 401);

  const { data, error } = await supabase.rpc("end_recurring_tenancy_charge", {
    p_organization_id: parsed.data.organizationId,
    p_schedule_id: scheduleId,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("You do not have finance access for this property.", 403);
    if (code.includes("CHARGE_SCHEDULE_NOT_FOUND")) return errorResponse("That monthly charge was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This is already being saved. Refresh in a moment.", 409);
    if (code.includes("RECURRING_CHARGE_NOT_ACTIVE")) return errorResponse("This monthly charge has already ended.", 409);
    if (code.includes("RENT_SCHEDULE_NOT_ENDABLE")) return errorResponse("Rent changes through a rent change, renewal or move-out.", 422);
    return errorResponse("The monthly charge could not be ended.", 422);
  }
  return NextResponse.json(data);
}
