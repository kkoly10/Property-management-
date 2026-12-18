import { NextResponse } from "next/server";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getOrganizationContext } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";
import { createClient } from "@/lib/supabase/server";
import { setWorkOrderResidentNoteSchema } from "@/lib/validation/maintenance";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

/** Save, change or clear the note the resident sees once the work is finished. */
export async function POST(request: Request, { params }: { params: Promise<{ workOrderId: string }> }) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return reply({ error: "Return to this workspace to update the note." }, 403);
  const workOrderId = queueRecordId((await params).workOrderId);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  const parsed = setWorkOrderResidentNoteSchema.safeParse(await request.json().catch(() => null));
  if (!workOrderId || !parsed.success || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
    return reply({ error: parsed.success ? "Check the note and try again." : parsed.error.issues[0]?.message ?? "Check the note and try again." }, 400);
  }
  const input = parsed.data;
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== input.organizationId) {
    return reply({ error: "Open the work order in the active workspace and try again." }, 409);
  }
  const client = await createClient();
  const { data, error } = await client.rpc("set_work_order_resident_note", {
    p_organization_id: input.organizationId, p_work_order_id: workOrderId, p_note: input.note, p_idempotency_key: idempotencyKey,
  });
  if (!error && data) return reply(data);
  const code = error?.message ?? "";
  if (code.includes("PROPERTY_SCOPE_DENIED")) return reply({ error: "You do not have maintenance access for this property." }, 403);
  if (code.includes("WORK_ORDER_NOT_FOUND")) return reply({ error: "That work order was not found." }, 404);
  if (code.includes("IDEMPOTENCY_CONFLICT")) return reply({ error: "This retry does not match the saved note. Refresh to see it." }, 409);
  if (code.includes("COMMAND_IN_PROGRESS")) return reply({ error: "The note is still being saved. Try again in a moment." }, 409);
  if (code.includes("WORK_ORDER_NOT_ELIGIBLE")) return reply({ error: "A canceled work order cannot carry a note for the resident." }, 422);
  if (code.includes("INVALID_RESIDENT_NOTE")) return reply({ error: "Keep the note for the resident under 1000 characters." }, 422);
  return reply({ error: "The note could not be saved. Try again." }, 503);
}
