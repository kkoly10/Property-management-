import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { SMS_CONSENT_VERSION } from "@/lib/notifications/sms";
import { confirmPhoneVerificationSchema } from "@/lib/validation/phone";

const errorResponse = (code: string, message: string, status: number, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ code, error: message, ...extra }, { status, headers: { "cache-control": "private, no-store" } });

/** Checks the code and, when it matches, saves the number with the consent wording the person agreed to. */
export async function POST(request: Request) {
  const parsed = confirmPhoneVerificationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Enter the 6-digit code.", 400);
  const idempotencyKey = request.headers.get("idempotency-key")?.trim();
  if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
    return errorResponse("INVALID_IDEMPOTENCY_KEY", "Use an idempotency key between 8 and 200 characters.", 400);
  }
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to confirm your number.", 401);

  const { data, error } = await supabase.rpc("confirm_phone_verification", {
    p_code: parsed.data.code, p_consent_version: SMS_CONSENT_VERSION, p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const message = error?.message ?? "";
    if (message.includes("PHONE_VERIFICATION_NOT_FOUND")) return errorResponse("PHONE_VERIFICATION_NOT_FOUND", "That code has expired. Send a new one.", 410);
    if (message.includes("PHONE_VERIFICATION_LOCKED")) return errorResponse("PHONE_VERIFICATION_LOCKED", "Too many wrong codes. Send a new one.", 429);
    if (message.includes("IDEMPOTENCY_CONFLICT")) return errorResponse("IDEMPOTENCY_CONFLICT", "This retry no longer matches the original request.", 409);
    return errorResponse("PHONE_VERIFICATION_FAILED", "The code could not be checked. Try again.", 500);
  }
  const result = data as { verified?: boolean; attemptsLeft?: number; phoneLast4?: string };
  if (!result.verified) {
    return errorResponse("VERIFICATION_CODE_WRONG", "That code is not right.", 422, { attemptsLeft: result.attemptsLeft ?? 0 });
  }
  return NextResponse.json({ verified: true, phoneLast4: result.phoneLast4 }, { headers: { "cache-control": "private, no-store" } });
}
