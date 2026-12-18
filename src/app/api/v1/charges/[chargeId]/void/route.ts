import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { voidTenancyChargeSchema } from "@/lib/validation/tenancy-charges";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** Cancel an unpaid charge, or replace it with a smaller one, by posting the exact reversing entry. */
export async function POST(request: Request, { params }: { params: Promise<{ chargeId: string }> }) {
  const { chargeId } = await params;
  if (!z.uuid().safeParse(chargeId).success) return errorResponse("That charge was not found.", 404);
  const parsed = voidTenancyChargeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the void details.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to change a charge.", 401);

  const { data, error } = await supabase.rpc("void_tenancy_charge", {
    p_organization_id: parsed.data.organizationId,
    p_charge_id: chargeId,
    p_reason: parsed.data.reason,
    p_replacement_amount_minor: parsed.data.replacementAmountMinor,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("You do not have finance access for this property.", 403);
    if (code.includes("CHARGE_NOT_FOUND")) return errorResponse("That charge was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This change is already being saved. Refresh in a moment.", 409);
    if (code.includes("CHARGE_HAS_PAYMENTS")) return errorResponse("A payment is applied to this charge. Reverse that payment first, or write off what is left.", 409);
    if (code.includes("PAYMENT_RESERVATION_CONFLICT")) return errorResponse("The resident is paying this charge online right now. Try again in a few minutes.", 409);
    if (code.includes("OPENING_BALANCE_NOT_VOIDABLE")) return errorResponse("An opening balance cannot be voided. Write it off if it will not be collected.", 422);
    if (code.includes("CHARGE_NOT_VOIDABLE")) return errorResponse("This charge is no longer open, so it cannot be voided.", 409);
    if (code.includes("REPLACEMENT_NOT_LOWER")) return errorResponse("The new amount must be lower than the charge. To bill more, add a separate charge.", 422);
    if (code.includes("RECEIVABLE_ACCOUNT_NOT_ACTIVE") || code.includes("ACCOUNTING_BOOK_NOT_OPEN")) return errorResponse("This tenancy's books are closed, so the charge cannot be changed.", 422);
    return errorResponse("The charge could not be changed.", 422);
  }
  return NextResponse.json(data, { status: 200 });
}
