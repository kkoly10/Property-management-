import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { forwardingAddressSchema } from "@/lib/validation/move-out";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** Where to send the deposit. A resident of the home, or staff who manage its lease, may set it. */
export async function POST(request: Request, { params }: { params: Promise<{ tenancyId: string }> }) {
  const { tenancyId } = await params;
  if (!z.uuid().safeParse(tenancyId).success) return errorResponse("That home was not found.", 404);
  const parsed = forwardingAddressSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Enter the full mailing address.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to save a forwarding address.", 401);

  const { data, error } = await supabase.rpc("set_tenancy_forwarding_address", {
    p_tenancy_id: tenancyId,
    p_address: parsed.data.address,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("TENANCY_SCOPE_DENIED")) return errorResponse("This home is unavailable for your account.", 403);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This address is already being saved. Refresh in a moment.", 409);
    if (code.includes("INVALID_FORWARDING_ADDRESS")) return errorResponse("Enter the full mailing address, up to 8 lines.", 422);
    if (code.includes("TENANCY_NOT_ELIGIBLE")) return errorResponse("This home does not take a forwarding address yet.", 422);
    return errorResponse("The address could not be saved.", 422);
  }
  return NextResponse.json(data, { status: 200 });
}
