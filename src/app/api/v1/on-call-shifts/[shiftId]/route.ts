import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { cancelOnCallShiftSchema } from "@/lib/validation/on-call";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ shiftId: string }> },
) {
  const { shiftId } = await params;
  if (!z.uuid().safeParse(shiftId).success) return errorResponse("That shift was not found.", 404);
  const parsed = cancelOnCallShiftSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("Refresh the page and try again.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to change on-call shifts.", 401);

  const { data, error } = await supabase.rpc("cancel_on_call_shift", {
    p_organization_id: parsed.data.organizationId,
    p_shift_id: shiftId,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("SCOPE_DENIED")) return errorResponse("You do not manage this shift.", 403);
    if (code.includes("ON_CALL_SHIFT_NOT_FOUND")) return errorResponse("That shift was not found.", 404);
    if (code.includes("ON_CALL_SHIFT_ALREADY_ENDED")) return errorResponse("That shift has already ended or was removed.", 409);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This is already being saved. Refresh in a moment.", 409);
    return errorResponse("The shift could not be removed.", 422);
  }
  return NextResponse.json(data, { status: 200 });
}
