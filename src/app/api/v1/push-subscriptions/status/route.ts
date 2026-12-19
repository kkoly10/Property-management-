import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getVapidKeys } from "@/lib/notifications/web-push";
import { pushDeviceStatusSchema } from "@/lib/validation/push-subscriptions";

/**
 * Whether push is on for the signed-in person on this browser. POST, because the browser's push address
 * is a capability and does not belong in a URL or an access log.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { endpoint?: unknown } | null;
  const endpoint = typeof body?.endpoint === "string" && body.endpoint.length <= 1024 ? body.endpoint : null;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return NextResponse.json({ code: "AUTHENTICATION_REQUIRED", error: "Sign in to see notification settings." }, { status: 401 });
  const { data, error } = await supabase.rpc("get_my_push_devices", { p_endpoint: endpoint });
  const parsed = pushDeviceStatusSchema.safeParse(data);
  if (error || !parsed.success) return NextResponse.json({ code: "PUSH_STATUS_UNAVAILABLE", error: "Notification settings are unavailable." }, { status: 503 });
  // The public half of the VAPID key: the browser needs it to subscribe. Null means this deployment
  // does not send push, and the device switch stays hidden.
  return NextResponse.json({ ...parsed.data, publicKey: getVapidKeys()?.publicKey ?? null });
}
