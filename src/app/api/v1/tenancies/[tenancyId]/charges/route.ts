import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { postTenancyChargeSchema } from "@/lib/validation/tenancy-charges";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** Bill a resident for something outside the rent schedule: a late fee, a utility, damages, prorated rent. */
export async function POST(request: Request, { params }: { params: Promise<{ tenancyId: string }> }) {
  const { tenancyId } = await params;
  if (!z.uuid().safeParse(tenancyId).success) return errorResponse("That tenancy was not found.", 404);
  const parsed = postTenancyChargeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the charge details.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to add a charge.", 401);

  const charge = parsed.data;
  const { data, error } = await supabase.rpc("post_tenancy_charge", {
    p_organization_id: charge.organizationId,
    p_tenancy_id: tenancyId,
    p_charge_type: charge.chargeType,
    p_description: charge.description,
    p_amount_minor: charge.amountMinor,
    p_due_date: charge.dueDate,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("You do not have finance access for this property.", 403);
    if (code.includes("TENANCY_NOT_FOUND")) return errorResponse("That tenancy was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This charge is already being saved. Refresh in a moment.", 409);
    if (code.includes("WORKSPACE_NEW_WORK_UNAVAILABLE")) return errorResponse("This workspace is closing, so new charges are paused.", 409);
    if (code.includes("INVALID_CHARGE_DUE_DATE")) return errorResponse("Choose a due date within a year of today.", 422);
    if (code.includes("INVALID_CHARGE")) return errorResponse("Check the charge type, description and amount.", 422);
    if (code.includes("TENANCY_NOT_CHARGEABLE")) return errorResponse("This tenancy can no longer be charged.", 422);
    if (code.includes("RECEIVABLE_ACCOUNT_NOT_ACTIVE") || code.includes("ACCOUNTING_BOOK_NOT_OPEN") || code.includes("SCHEDULE_BOOK_CURRENCY_MISMATCH")) {
      return errorResponse("This tenancy's books are closed or misconfigured, so it cannot be charged.", 422);
    }
    return errorResponse("The charge could not be added.", 422);
  }
  return NextResponse.json(data, { status: 201 });
}
