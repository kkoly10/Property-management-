import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { cashApplicationActorHeader, transitionUnappliedRentCashSchema } from "@/lib/validation/finance";

const reject = (message: string, status: number) => NextResponse.json({ error: message, code: "CASH_APPLICATION_REJECTED" }, { status });
const unconfirmed = () => NextResponse.json({ error: "The allocation response could not be confirmed. Retry the same request to recover its result.",
  code: "CASH_APPLICATION_UNCONFIRMED" }, { status: 503 });

export async function POST(request: Request, { params }: { params: Promise<{ paymentId: string }> }) {
  const paymentId = z.uuid().safeParse((await params).paymentId);
  if (!paymentId.success) return reject("Payment unavailable.", 404);
  const parsed = transitionUnappliedRentCashSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reject(parsed.error.issues[0]?.message ?? "Check the cash allocation.", 400);

  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return reject("Sign in to manage payment allocations.", 401);
    const change = parsed.data;
    const actorId = request.headers.get(cashApplicationActorHeader);
    if (actorId !== null && (actorId !== auth.user.id || change.organizationId !== await getActiveOrganizationId())) {
      return reject("The signed-in account or workspace changed. Reopen this payment before continuing.", 409);
    }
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
      if (code.includes("COMMAND_IN_PROGRESS")) return unconfirmed();
      if (code.includes("SCOPE_DENIED")) return reject("You do not have finance access for this payment.", 403);
      if (code.includes("NOT_FOUND")) return reject("The payment or cash application is unavailable.", 404);
      if (code.includes("EXCEEDED") || code.includes("EXCEEDS_AVAILABLE") || code.includes("ALLOCATION_CHARGE_NOT_AVAILABLE")) {
        return reject("The selected charge or unapplied cash balance can no longer cover this amount.", 409);
      }
      if (code.includes("PAYMENT_VERSION_CONFLICT") || code.includes("CASH_APPLICATION_CHANGED") || code.includes("IDEMPOTENCY_CONFLICT")) {
        return reject("This payment changed. Refresh and review the current allocation.", 409);
      }
      if (code === "ACCOUNTING_BOOK_NOT_OPEN") return reject("The accounting book must be open to change this allocation.", 409);
      if (code.includes("PAYMENT_CASH_NOT_EDITABLE")) return reject("The current payment or refund status prevents this allocation.", 409);
      return unconfirmed();
    }
    return NextResponse.json(data, { status: 201 });
  } catch {
    return unconfirmed();
  }
}
