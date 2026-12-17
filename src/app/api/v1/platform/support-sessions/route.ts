import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { startSupportSessionSchema, supportExpectedActorHeader, supportRejectionHeader } from "@/lib/validation/platform-support";

const refusal = (message: string, status: number, reason = "1") =>
  NextResponse.json({ error: message }, { status, headers: { [supportRejectionHeader]: reason } });

export async function POST(request: Request) {
  const parsed = startSupportSessionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refusal(parsed.error.issues[0]?.message ?? "Check the support-session details.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return refusal("Sign in to open a support session.", 401);
  const expectedActor = request.headers.get(supportExpectedActorHeader);
  if (expectedActor !== null && expectedActor !== auth.user.id) return refusal("The signed-in support account changed.", 403);

  const input = parsed.data;
  const key = request.headers.get("idempotency-key") ?? input.idempotencyKey;
  const { data, error } = await supabase.rpc("start_support_session", {
    p_organization_id: input.organizationId,
    p_reason: input.reason,
    p_ttl_minutes: input.ttlMinutes,
    p_idempotency_key: key,
  });

  if (error || !data) {
    const code = error?.message ?? "";
    if (code === "MFA_STEP_UP_REQUIRED") return refusal("Multi-factor step-up is required before opening a support session.", 403, "mfa");
    if (code === "NOT_PLATFORM_ACTOR") return refusal("Your account is not a platform support actor.", 403);
    if (code === "ORGANIZATION_NOT_FOUND") return refusal("That organization was not found.", 404);
    if (code === "AUDIT_REASON_REQUIRED" || code === "INVALID_SUPPORT_REASON") return refusal("Enter a support reason of 8–500 characters.", 422);
    if (code === "INVALID_SUPPORT_TTL") return refusal("Choose a session length between 5 and 240 minutes.", 422);
    if (code === "SUPPORT_SESSION_ALREADY_ACTIVE") return refusal("You already have an active support session. End it before opening another — only one is allowed at a time.", 409);
    if (code === "IDEMPOTENCY_CONFLICT") return refusal("This retry no longer matches the original request.", 409);
    if (code === "COMMAND_IN_PROGRESS") return NextResponse.json({ error: "This session is already being opened. Try again in a moment." }, { status: 409 });
    return NextResponse.json({ error: "Opening the support session could not be confirmed." }, { status: 503 });
  }

  return NextResponse.json(data, { status: 201, headers: { "idempotency-key": key } });
}
