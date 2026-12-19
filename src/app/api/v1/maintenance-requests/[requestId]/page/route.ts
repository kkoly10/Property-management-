import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { acknowledgeMaintenancePageSchema } from "@/lib/validation/on-call";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** "I'm on it": the emergency page is answered and the team's backups are not woken. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ requestId: string }> },
) {
  const { requestId } = await params;
  if (!z.uuid().safeParse(requestId).success) return errorResponse("That maintenance request was not found.", 404);
  const parsed = acknowledgeMaintenancePageSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("Refresh the request and try again.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the request and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to answer this page.", 401);

  const { data, error } = await supabase.rpc("acknowledge_maintenance_page", {
    p_organization_id: parsed.data.organizationId,
    p_maintenance_request_id: requestId,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("SCOPE_DENIED")) return errorResponse("You do not have maintenance access for this property.", 403);
    if (code.includes("MAINTENANCE_REQUEST_NOT_FOUND") || code.includes("MAINTENANCE_PAGE_NOT_FOUND")) return errorResponse("Nobody was paged for this request.", 404);
    if (code.includes("ALREADY_ACKNOWLEDGED")) return errorResponse("Someone on the team already answered this page.", 409);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This is already being saved. Refresh in a moment.", 409);
    return errorResponse("The page could not be answered.", 422);
  }
  return NextResponse.json(data, { status: 200 });
}
