import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { issueFinalStatementSchema } from "@/lib/validation/move-out";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** Freeze and send the itemized move-out statement. Issuing again creates a new version. */
export async function POST(request: Request, { params }: { params: Promise<{ tenancyId: string }> }) {
  const { tenancyId } = await params;
  if (!z.uuid().safeParse(tenancyId).success) return errorResponse("That tenancy was not found.", 404);
  const parsed = issueFinalStatementSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the statement note.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the page and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to issue a statement.", 401);

  const { data, error } = await supabase.rpc("issue_tenancy_final_statement", {
    p_organization_id: parsed.data.organizationId,
    p_tenancy_id: tenancyId,
    p_note: parsed.data.note ?? null,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED")) return errorResponse("You do not have finance access for this property.", 403);
    if (code.includes("TENANCY_NOT_FOUND")) return errorResponse("That tenancy was not found.", 404);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This statement is already being issued. Refresh in a moment.", 409);
    if (code.includes("MOVE_OUT_NOT_RECORDED")) return errorResponse("Record the move-out before issuing the final statement.", 422);
    if (code.includes("INVALID_STATEMENT_NOTE")) return errorResponse("Keep the note under 1,000 characters.", 422);
    return errorResponse("The statement could not be issued.", 422);
  }
  return NextResponse.json(data, { status: 201 });
}
