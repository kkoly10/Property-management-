import { NextResponse } from "next/server";
import { matchesSecret } from "@/lib/runtime/worker-auth";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// The carrier-standard opt-out and opt-in words, as the relay forwards a reply's first word.
const STOP_WORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT"]);
const START_WORDS = new Set(["START", "UNSTOP", "YES"]);

/**
 * The SMS relay reports replies here, authenticated with the same secret Crecy uses to call it.
 * STOP pauses every text to that number at once; START resumes them. Anything else is acknowledged and
 * ignored: help replies are the relay's and the carrier's job.
 */
export async function POST(request: Request) {
  const presented = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  if (!matchesSecret(presented, process.env.CRECY_SMS_RELAY_SECRET)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const body = await request.json().catch(() => null) as { from?: unknown; text?: unknown } | null;
  const from = typeof body?.from === "string" ? body.from.trim() : "";
  const word = typeof body?.text === "string" ? body.text.trim().split(/\s+/)[0]?.toUpperCase().replace(/[^A-Z]/g, "") ?? "" : "";
  if (!/^\+[1-9][0-9]{7,14}$/.test(from)) return NextResponse.json({ error: "A sender number in E.164 form is required." }, { status: 400 });
  const keyword = STOP_WORDS.has(word) ? "STOP" : START_WORDS.has(word) ? "START" : null;
  if (!keyword) return NextResponse.json({ handled: false });
  const { data, error } = await createAdminClient().rpc("record_sms_keyword", { p_phone: from, p_keyword: keyword });
  // A 5xx makes the relay retry: an opt-out must not be lost to a transient failure.
  if (error) return NextResponse.json({ error: "The reply could not be recorded." }, { status: 503 });
  return NextResponse.json({ handled: true, keyword, ...(data as object) });
}
