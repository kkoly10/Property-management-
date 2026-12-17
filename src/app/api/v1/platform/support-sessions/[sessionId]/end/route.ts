import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { endSupportSessionSchema, supportExpectedActorHeader, supportRejectionHeader } from "@/lib/validation/platform-support";

const refusal = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status, headers: { [supportRejectionHeader]: "1" } });

export async function POST(request: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const parsed = endSupportSessionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refusal(parsed.error.issues[0]?.message ?? "Check the request.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return refusal("Sign in to end a support session.", 401);
  const expectedActor = request.headers.get(supportExpectedActorHeader);
  if (expectedActor !== null && expectedActor !== auth.user.id) return refusal("The signed-in support account changed.", 403);

  const input = parsed.data;
  const key = request.headers.get("idempotency-key") ?? input.idempotencyKey;
  const { data, error } = await supabase.rpc("end_support_session", {
    p_organization_id: input.organizationId,
    p_support_session_id: sessionId,
    p_disposition: input.disposition,
    p_idempotency_key: key,
  });

  if (error || !data) {
    const code = error?.message ?? "";
    if (code === "NOT_PLATFORM_ACTOR") return refusal("Your account is not a platform support actor.", 403);
    if (code === "SUPPORT_SESSION_FORBIDDEN") return refusal("You cannot end another actor's support session.", 403);
    if (code === "SUPPORT_SESSION_NOT_FOUND") return refusal("That support session was not found.", 404);
    if (code === "SUPPORT_SESSION_NOT_ACTIVE") return refusal("That support session is already closed.", 422);
    if (code === "INVALID_SUPPORT_DISPOSITION") return refusal("Choose how to close the session.", 422);
    if (code === "IDEMPOTENCY_CONFLICT") return refusal("This retry no longer matches the original request.", 409);
    if (code === "COMMAND_IN_PROGRESS") return NextResponse.json({ error: "This session is already being closed. Try again in a moment." }, { status: 409 });
    return NextResponse.json({ error: "Ending the support session could not be confirmed." }, { status: 503 });
  }

  return NextResponse.json(data, { status: 200, headers: { "idempotency-key": key } });
}
