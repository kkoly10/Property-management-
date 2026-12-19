import { NextResponse } from "next/server";
import { originForRequestHost } from "@/lib/runtime/host";
import { createClient } from "@/lib/supabase/server";
import { isPushServiceEndpoint } from "@/lib/notifications/web-push";
import { PUSH_SUBSCRIPTION_COOKIE, pushEndpointSchema, registerPushSubscriptionSchema } from "@/lib/validation/push-subscriptions";

const errorResponse = (code: string, message: string, status: number) => NextResponse.json({ code, error: message }, { status });
const cookieOptions = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 400 };

/** Turns push on for this browser. The site it was turned on from is taken from the request, never the body. */
export async function POST(request: Request) {
  const parsed = registerPushSubscriptionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("INVALID_REQUEST", "This browser's push details could not be read.", 400);
  if (!isPushServiceEndpoint(parsed.data.endpoint)) {
    return errorResponse("PUSH_ENDPOINT_NOT_ALLOWED", "This browser's push service is not supported.", 422);
  }
  const idempotencyKey = request.headers.get("idempotency-key")?.trim();
  if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
    return errorResponse("INVALID_IDEMPOTENCY_KEY", "Use an idempotency key between 8 and 200 characters.", 400);
  }
  const origin = originForRequestHost(request.headers.get("host"), new URL(request.url).protocol);
  if (!origin) return errorResponse("PUSH_ORIGIN_INVALID", "Notifications cannot be turned on from this address.", 422);

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to turn on notifications.", 401);

  const { data, error } = await supabase.rpc("register_push_subscription", {
    p_endpoint: parsed.data.endpoint,
    p_p256dh: parsed.data.keys.p256dh,
    p_auth: parsed.data.keys.auth,
    p_origin: origin,
    p_device_label: parsed.data.deviceLabel ?? null,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) {
    const message = error?.message ?? "";
    if (message.includes("PUSH_ENDPOINT_NOT_ALLOWED")) return errorResponse("PUSH_ENDPOINT_NOT_ALLOWED", "This browser's push service is not supported.", 422);
    if (message.includes("PUSH_KEYS_INVALID")) return errorResponse("PUSH_KEYS_INVALID", "This browser's push details could not be read.", 422);
    if (message.includes("IDEMPOTENCY_CONFLICT")) return errorResponse("IDEMPOTENCY_CONFLICT", "This retry no longer matches the original request.", 409);
    return errorResponse("PUSH_REGISTRATION_FAILED", "Notifications could not be turned on. Try again.", 500);
  }
  const response = NextResponse.json(data);
  const subscriptionId = (data as { subscriptionId?: unknown }).subscriptionId;
  if (typeof subscriptionId === "string") response.cookies.set(PUSH_SUBSCRIPTION_COOKIE, subscriptionId, cookieOptions);
  return response;
}

/** Turns push off for this browser. */
export async function DELETE(request: Request) {
  const parsed = pushEndpointSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("INVALID_REQUEST", "This browser's push details could not be read.", 400);
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to turn off notifications.", 401);
  const { data, error } = await supabase.rpc("remove_push_subscription", {
    p_endpoint: parsed.data.endpoint, p_subscription_id: null, p_reason: "removed",
  });
  if (error || !data) return errorResponse("PUSH_REMOVAL_FAILED", "Notifications could not be turned off. Try again.", 500);
  const response = NextResponse.json(data);
  response.cookies.set(PUSH_SUBSCRIPTION_COOKIE, "", { ...cookieOptions, maxAge: 0 });
  return response;
}
