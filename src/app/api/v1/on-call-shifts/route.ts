import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { scheduleOnCallShiftSchema } from "@/lib/validation/on-call";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function POST(request: Request) {
  const parsed = scheduleOnCallShiftSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the shift and try again.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to schedule on-call shifts.", 401);

  const { data, error } = await supabase.rpc("schedule_on_call_shift", {
    p_organization_id: parsed.data.organizationId,
    p_membership_id: parsed.data.membershipId,
    p_property_id: parsed.data.propertyId,
    p_starts_at: parsed.data.startsAt,
    p_ends_at: parsed.data.endsAt,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("ORGANIZATION_SCOPE_DENIED")) return errorResponse("Only someone who manages maintenance at every property can schedule an all-properties shift.", 403);
    if (code.includes("SCOPE_DENIED")) return errorResponse("You do not manage maintenance at that property.", 403);
    if (code.includes("PROPERTY_NOT_FOUND")) return errorResponse("That property was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This shift is already being saved. Refresh in a moment.", 409);
    if (code.includes("ON_CALL_MEMBER_NOT_ELIGIBLE")) return errorResponse("That person cannot take repair requests at that property.", 422);
    if (code.includes("ON_CALL_SHIFT_LENGTH_INVALID")) return errorResponse("A shift must end after it starts and last at most 14 days.", 422);
    if (code.includes("ON_CALL_SHIFT_WINDOW_INVALID")) return errorResponse("Choose a shift that has not ended and starts within 120 days.", 422);
    return errorResponse("The shift could not be scheduled.", 422);
  }
  return NextResponse.json(data, { status: 201 });
}
