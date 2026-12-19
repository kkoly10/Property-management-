import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { setDisplayNameSchema } from "@/lib/validation/staff-photos";

const errorResponse = (code: string, message: string, status: number) =>
  NextResponse.json({ code, error: message }, { status });

export async function PUT(request: Request) {
  const parsed = setDisplayNameSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Check your name.", 400);
  const idempotencyKey = request.headers.get("idempotency-key")?.trim();
  if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
    return errorResponse("INVALID_IDEMPOTENCY_KEY", "Use an idempotency key between 8 and 200 characters.", 400);
  }

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to change your name.", 401);

  const { data, error } = await supabase.rpc("set_my_display_name", {
    p_display_name: parsed.data.displayName,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const message = error?.message ?? "";
    if (message.includes("AUTHENTICATION_REQUIRED")) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to change your name.", 401);
    if (message.includes("DISPLAY_NAME_INVALID")) return errorResponse("DISPLAY_NAME_INVALID", "Enter your name, not an email address.", 422);
    if (message.includes("DISPLAY_NAME_LENGTH")) return errorResponse("DISPLAY_NAME_LENGTH", "Use between 1 and 80 characters.", 422);
    if (message.includes("IDEMPOTENCY_CONFLICT")) return errorResponse("IDEMPOTENCY_CONFLICT", "This retry no longer matches the original name.", 409);
    if (message.includes("COMMAND_IN_PROGRESS")) return errorResponse("COMMAND_IN_PROGRESS", "Your name is still being saved. Try again in a moment.", 409);
    return errorResponse("DISPLAY_NAME_FAILED", "Your name could not be saved.", 500);
  }
  return NextResponse.json(data);
}
