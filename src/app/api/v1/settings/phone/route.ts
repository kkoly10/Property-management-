import { randomInt } from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getSmsRelayConfig, sendSms, verificationSmsBody } from "@/lib/notifications/sms";
import { SMS_VERIFICATION_TIMEOUT_MS } from "@/lib/runtime/budget";
import { smsStatusSchema, startPhoneVerificationSchema } from "@/lib/validation/phone";

const errorResponse = (code: string, message: string, status: number) =>
  NextResponse.json({ code, error: message }, { status, headers: { "cache-control": "private, no-store" } });

/** Whether this deployment texts, and the caller's number as the last four digits only. */
export async function GET() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to see text message settings.", 401);
  const { data, error } = await supabase.rpc("get_my_sms_status");
  const status = smsStatusSchema.safeParse(data);
  if (error || !status.success) return errorResponse("SMS_STATUS_UNAVAILABLE", "Text message settings are unavailable.", 503);
  return NextResponse.json({ configured: getSmsRelayConfig() !== null, ...status.data }, { headers: { "cache-control": "private, no-store" } });
}

/**
 * Texts a six-digit code to the number. The code is minted here and handed to a service-only database
 * call, so no browser can choose the code that proves a number it does not hold.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const parsed = startPhoneVerificationSchema.safeParse(body);
  if (!parsed.success) return errorResponse("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "Check the number.", 400);
  const relay = getSmsRelayConfig();
  if (!relay) return errorResponse("SMS_NOT_CONFIGURED", "Text messages are not available yet.", 503);

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to add a mobile number.", 401);

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { data, error } = await createAdminClient().rpc("start_phone_verification", {
    p_user_id: auth.user.id, p_phone: parsed.data.phone, p_code: code,
  });
  if (error || !data) {
    const message = error?.message ?? "";
    if (message.includes("PHONE_INVALID")) return errorResponse("PHONE_INVALID", "Enter a US, Canadian or Mexican mobile number.", 422);
    if (message.includes("RATE_LIMITED")) return errorResponse("PHONE_VERIFICATION_RATE_LIMITED", "Too many codes were sent. Wait an hour and try again.", 429);
    return errorResponse("PHONE_VERIFICATION_FAILED", "A code could not be sent. Try again.", 500);
  }
  const verificationId = String((data as { verificationId?: unknown }).verificationId ?? "");
  const locale = body?.locale === "es-MX" ? "es-MX" : "en-US";
  const sent = await sendSms(relay, {
    kind: "verification", to: parsed.data.phone, body: verificationSmsBody(code, locale), locale, idempotencyKey: verificationId,
  }, SMS_VERIFICATION_TIMEOUT_MS);
  if (!sent.ok) return errorResponse("SMS_SEND_FAILED", "We could not text that number. Check it and try again.", 502);
  return NextResponse.json({ pendingLast4: parsed.data.phone.slice(-4) }, { status: 202, headers: { "cache-control": "private, no-store" } });
}

/** Removes the number: consent is withdrawn and every text box is unchecked. */
export async function DELETE() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to remove your number.", 401);
  const { data, error } = await supabase.rpc("remove_my_phone");
  if (error || !data) return errorResponse("PHONE_REMOVAL_FAILED", "The number could not be removed. Try again.", 500);
  return NextResponse.json(data, { headers: { "cache-control": "private, no-store" } });
}
