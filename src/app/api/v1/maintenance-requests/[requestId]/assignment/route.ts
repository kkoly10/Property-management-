import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { maintenanceAssignmentSchema } from "@/lib/validation/maintenance-assignment";

const errorResponse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ requestId: string }> },
) {
  const { requestId } = await params;
  if (!z.uuid().safeParse(requestId).success) return errorResponse("That maintenance request was not found.", 404);
  const parsed = maintenanceAssignmentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check who should handle this request.", 400);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return errorResponse("Refresh the request and try again.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to assign maintenance.", 401);

  const { data, error } = await supabase.rpc("assign_maintenance_request", {
    p_organization_id: parsed.data.organizationId,
    p_maintenance_request_id: requestId,
    p_assignee_membership_id: parsed.data.assigneeMembershipId,
    p_expected_version: parsed.data.expectedVersion,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const code = error?.message ?? "";
    if (code.includes("PROPERTY_SCOPE_DENIED") || code.includes("ORGANIZATION_SCOPE_DENIED")) return errorResponse("You do not have maintenance access for this property.", 403);
    if (code.includes("MAINTENANCE_REQUEST_NOT_FOUND")) return errorResponse("That maintenance request was not found.", 404);
    if (code.includes("VERSION_CONFLICT")) return errorResponse("Someone else just changed this request. Refresh and try again.", 409);
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return errorResponse("This change is already being saved. Refresh in a moment.", 409);
    if (code.includes("MAINTENANCE_REQUEST_NOT_ASSIGNABLE")) return errorResponse("A finished or canceled request cannot be reassigned.", 422);
    if (code.includes("MAINTENANCE_ASSIGNEE_NOT_ELIGIBLE")) return errorResponse("That person cannot manage maintenance at this property.", 422);
    return errorResponse("The request could not be reassigned.", 422);
  }
  return NextResponse.json(data, { status: 200 });
}
