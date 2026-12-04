import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { transitionUnappliedRentCashSchema } from "@/lib/validation/finance";

const reject = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function POST(request: Request, { params }: { params: Promise<{ paymentId: string }> }) {
  const paymentId = z.uuid().safeParse((await params).paymentId);
  if (!paymentId.success) return reject("Payment unavailable.", 404);
  const parsed = transitionUnappliedRentCashSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reject(parsed.error.issues[0]?.message ?? "Check the cash allocation.", 400);

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return reject("Sign in to manage payment allocations.", 401);

  const change = parsed.data;
  const { data, error } = await supabase.rpc("transition_unapplied_rent_cash", {
    p_organization_id: change.organizationId,
    p_payment_id: paymentId.data,
    p_expected_version: change.expectedVersion,
    p_action: change.action,
    p_allocations: change.action === "apply" ? change.allocations : null,
    p_application_journal_id: change.action === "reverse" ? change.applicationJournalId : null,
    p_reason: change.reason,
    p_operation_key: change.operationKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("SCOPE_DENIED")) return reject("You do not have finance access for this payment.", 403);
    if (code.includes("NOT_FOUND")) return reject("The payment or cash application is unavailable.", 404);
    if (code.includes("EXCEEDED") || code.includes("EXCEEDS_AVAILABLE") || code.includes("ALLOCATION_CHARGE_NOT_AVAILABLE")) {
      return reject("The selected charge or unapplied cash balance can no longer cover this amount.", 409);
    }
    if (code.includes("PAYMENT_VERSION_CONFLICT") || code.includes("CASH_APPLICATION_CHANGED") || code.includes("IDEMPOTENCY_CONFLICT")) {
      return reject("This payment changed. Refresh and review the current allocation.", 409);
    }
    if (code.includes("PAYMENT_CASH_NOT_EDITABLE")) return reject("The current payment or refund status prevents this allocation.", 409);
    return reject("The cash allocation could not be saved.", 422);
  }
  return NextResponse.json(data, { status: 201 });
}
