import { NextResponse } from "next/server";
import { workOrderReviewContextMatches } from "@/lib/api/work-order-review-context";
import { createClient } from "@/lib/supabase/server";
import { workOrderEstimateApprovalSchema } from "@/lib/validation/maintenance";

export async function POST(request: Request, { params }: { params: Promise<{ workOrderId: string }> }) {
  const { workOrderId } = await params;
  const parsed = workOrderEstimateApprovalSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return NextResponse.json({ error: "Sign in to request estimate approval." }, { status: 401 });
  const input = parsed.data;
  if (!await workOrderReviewContextMatches(input, auth.user.id)) {
    return NextResponse.json({ error: "The signed-in account or workspace changed. Reopen this work order before continuing." }, { status: 409 });
  }
  const { data, error } = await supabase.rpc("request_work_order_estimate_approval", {
    p_organization_id: input.organizationId,
    p_work_order_id: workOrderId,
    p_amount_minor: input.amountMinor,
    p_currency_code: input.currencyCode,
    p_expected_version: input.expectedVersion,
    p_reason: input.memo,
    p_idempotency_key: request.headers.get("idempotency-key") ?? crypto.randomUUID(),
  });
  if (!error && data) return NextResponse.json(data);

  const code = error?.message ?? "";
  if (code.includes("ORGANIZATION_SCOPE_DENIED")) return NextResponse.json({ error: "Your workspace access has ended." }, { status: 403 });
  if (code.includes("WORK_ORDER_NOT_FOUND")) return NextResponse.json({ error: "That work order was not found." }, { status: 404 });
  if (code.includes("WORK_ORDER_VERSION_CONFLICT") || code.includes("IDEMPOTENCY_CONFLICT")) {
    return NextResponse.json({ error: "The estimate review changed. Refresh and try again." }, { status: 409 });
  }
  if (code.includes("OWNER_APPROVER_NOT_CONFIGURED")) return NextResponse.json({ error: "Add an active owner interest and request approval again." }, { status: 422 });
  if (code.includes("WORK_ORDER_COST_CURRENCY_MISMATCH")) return NextResponse.json({ error: "The currency must match the property's accounting book." }, { status: 422 });
  if (code.includes("WORK_ORDER_ESTIMATE_REVIEW_UNAVAILABLE")) return NextResponse.json({ error: "Estimate revisions are available before work starts." }, { status: 422 });
  if (code.includes("INVALID_WORK_ORDER_ESTIMATE_REVISION")) return NextResponse.json({ error: "Enter a positive estimate and a revision reason." }, { status: 422 });
  return NextResponse.json({ error: "Retry to confirm whether estimate approval was requested." }, { status: 502 });
}
