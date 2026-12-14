import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { ownerApprovalDecisionSchema } from "@/lib/validation/maintenance";
import {
  ownerApprovalExpectedActorHeader, ownerApprovalOperationReceiptHeader, ownerApprovalRejectionHeader, readOwnerApprovalDecisionReceipt,
} from "@/lib/validation/owner-approval-recovery";

const refusals = [
  { code: "OWNER_APPROVAL_SCOPE_DENIED", status: 403, message: "This approval is not assigned to your owner entity." },
  { code: "MFA_STEP_UP_REQUIRED", status: 403, message: "Verify your identity with multi-factor authentication before deciding this high-value request." },
  { code: "OWNER_APPROVAL_NOT_FOUND", status: 404, message: "That approval request was not found." },
  { code: "OWNER_APPROVAL_ROSTER_CHANGED", status: 409, message: "The property ownership changed. Ask the property team for a current approval request." },
  { code: "OWNER_APPROVAL_INACTIVE", status: 409, message: "This approval request has been closed. Refresh to see the current request." },
  { code: "VERSION_CONFLICT", status: 409, message: "This request changed since you opened it. Refresh to see the recorded decision." },
  { code: "OWNER_APPROVAL_ALREADY_DECIDED", status: 409, message: "This request changed since you opened it. Refresh to see the recorded decision." },
  { code: "IDEMPOTENCY_CONFLICT", status: 409, message: "This retry no longer matches the original decision." },
];

export async function POST(request: Request, { params }: { params: Promise<{ approvalId: string }> }) {
  const { approvalId } = await params;
  const expectedActorId = request.headers.get(ownerApprovalExpectedActorHeader);
  const guarded = expectedActorId !== null;
  const operationKey = request.headers.get("idempotency-key") ?? crypto.randomUUID();
  const errorResponse = (message: string, status: number, definitive = true) => NextResponse.json({ error: message }, {
    status, headers: guarded && definitive ? { [ownerApprovalRejectionHeader]: "true" } : undefined,
  });
  const unconfirmed = () => errorResponse("The decision could not be confirmed. Retry the same decision.", 502, false);

  const parsed = ownerApprovalDecisionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the approval decision.", 400);
  if (guarded && (!z.uuid().safeParse(expectedActorId).success || !z.uuid().safeParse(request.headers.get("idempotency-key")).success)) {
    return errorResponse("Reopen this approval before recording a decision.", 400);
  }

  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (guarded && authError?.name === "AuthRetryableFetchError") return unconfirmed();
    if (authError || !auth.user) return errorResponse("Sign in to respond to this approval.", 401);
    if (guarded && expectedActorId.toLowerCase() !== auth.user.id) {
      return errorResponse("Sign in with the original owner account to retry this decision.", 409);
    }

    const approval = parsed.data;
    const { data, error } = await supabase.rpc("respond_to_owner_approval", {
      p_approval_request_id: approvalId,
      p_decision: approval.decision,
      p_reason: approval.reason ?? null,
      p_expected_version: approval.expectedVersion,
      p_idempotency_key: operationKey,
    });
    if (error || !data) {
      const code = error?.message ?? "";
      const refusal = refusals.find((entry) => guarded ? code === entry.code : code.includes(entry.code));
      if (refusal) return errorResponse(refusal.message, refusal.status, refusal.code !== "IDEMPOTENCY_CONFLICT");
      return guarded ? unconfirmed() : errorResponse("The approval decision could not be recorded.", 422);
    }
    if (!guarded) return NextResponse.json(data, { status: 200 });

    const receipt = readOwnerApprovalDecisionReceipt(data, { approvalRequestId: approvalId.toLowerCase(), ...approval });
    if (!receipt) return unconfirmed();
    return NextResponse.json(data, { status: 200, headers: { [ownerApprovalOperationReceiptHeader]: operationKey } });
  } catch (error) {
    if (guarded) return unconfirmed();
    throw error;
  }
}
