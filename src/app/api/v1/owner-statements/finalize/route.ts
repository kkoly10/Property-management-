import { NextResponse } from "next/server";
import { paymentReviewIssue } from "@/lib/organization/payment-review";
import { createClient } from "@/lib/supabase/server";
import { paymentReviewActorHeader } from "@/lib/validation/finance";
import { finalizeOwnerStatementSchema, matchingOwnerStatementReceipt, ownerPayableBelowRemittedCode, ownerStatementRejectedCode } from "@/lib/validation/owner-statements";

const unconfirmed = () => NextResponse.json({ error: "The finalization outcome could not be confirmed. Retry the same finalization to recover its result." }, { status: 502 });

export async function POST(request: Request) {
  const reviewed = request.headers.has(paymentReviewActorHeader);
  const reject = (error: string, status: number) => NextResponse.json(reviewed ? { error, code: ownerStatementRejectedCode } : { error }, { status });
  const parsed = finalizeOwnerStatementSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reject(parsed.error.issues[0]?.message ?? "Check the statement details.", 400);

  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return reject("Sign in to finalize an owner statement.", 401);
    const idempotencyKey = request.headers.get("idempotency-key");
    if (!idempotencyKey) return reject("An idempotency key is required to finalize a statement.", 400);
    const statement = parsed.data;
    const review = await paymentReviewIssue(request, auth.user.id, statement.organizationId, idempotencyKey);
    if (review === "invalid") return reject("Reopen this statement before finalizing it.", 400);
    if (review === "changed") return NextResponse.json({ code: "REVIEW_SCOPE_CHANGED",
      error: "The signed-in account or workspace changed. Return to the original account and workspace to continue." }, { status: 409 });
    if (review === "unavailable") return unconfirmed();

    const { data, error } = await supabase.rpc("finalize_owner_statement", {
      p_organization_id: statement.organizationId,
      p_accounting_book_id: statement.accountingBookId,
      p_owner_entity_id: statement.ownerEntityId,
      p_property_id: statement.propertyId,
      p_period_start: statement.periodStart,
      p_period_end: statement.periodEnd,
      p_expected_calculation_hash: statement.expectedCalculationHash,
      p_idempotency_key: idempotencyKey,
      p_correction_reason: statement.correctionReason ?? null,
    });
    if (error || !data) {
      const code = error?.message ?? "";
      if (reviewed && code.includes("COMMAND_IN_PROGRESS")) return unconfirmed();
      if (code.includes("OWNER_STATEMENT_SCOPE_DENIED")) return reject("You need owner and finance management access for this property.", 403);
      if (code.includes("OWNER_STATEMENT_PLAN_UNAVAILABLE")) return reject("Owner statements require an active Growth or Pro plan.", 403);
      if (code.includes("OWNER_STATEMENT_CALCULATION_CHANGED")) return reject("The ledger changed after this calculation. Recalculate before finalizing.", 409);
      if (code.includes("OWNER_STATEMENT_ALREADY_FINALIZED")) return reject("This exact calculation is already finalized.", 409);
      if (error?.code === "23514" && code === ownerPayableBelowRemittedCode) {
        return NextResponse.json({ code, error: "Recorded remittances leave too little owner payable for this correction." }, { status: 409 });
      }
      if (code.includes("OWNER_STATEMENT_CORRECTION_REASON_REQUIRED")) return reject("Explain why this corrected statement is being issued.", 422);
      if (code.includes("IDEMPOTENCY_CONFLICT")) return reject("This retry no longer matches the original statement.", 409);
      if (code.includes("OWNER_INTEREST_NOT_EFFECTIVE")) return reject("This owner has no effective interest during the selected period.", 422);
      if (code.includes("OWNERSHIP_ALLOCATION_INCOMPLETE")) return reject("Ownership fractions are incomplete or overlap on a posted ledger date.", 422);
      if (code.includes("OWNER_STATEMENT_CONTEXT_NOT_FOUND")) return reject("The owner, property, or accounting book was not found.", 404);
      return reviewed ? unconfirmed() : reject("The owner statement could not be finalized.", 422);
    }
    if (reviewed && !matchingOwnerStatementReceipt(data, statement.expectedCalculationHash)) return unconfirmed();
    return NextResponse.json(data, { status: 201 });
  } catch (error) {
    if (!reviewed) throw error;
    return unconfirmed();
  }
}
