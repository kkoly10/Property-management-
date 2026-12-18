import { z } from "zod";
import { editError, editResponse, editsUnavailable, mapEditError, readIdempotencyKey, readOrganizationId } from "@/lib/record-edits/http";
import { createClient } from "@/lib/supabase/server";
import { firstIssue, unitLabelSchema } from "@/lib/validation/record-edits";

const copy = {
  notFound: "This unit is not in this workspace.",
  denied: "You do not manage this unit's property.",
  version: "This unit changed in another session. Reload it before saving again.",
  failed: "The unit label could not be saved.",
  rules: [
    { sentinel: "UNIT_CODE_TAKEN", status: 409, message: "Another unit at this property already uses that label." },
    { sentinel: "UNIT_ARCHIVED", status: 422, message: "Archived units cannot be relabeled." },
    { sentinel: "INVALID_UNIT_CODE", status: 422, message: "Enter a unit label of up to 80 characters." },
  ],
} as const;

async function unitIdFrom(context: { params: Promise<{ unitId: string }> }) {
  const parsed = z.uuid().safeParse((await context.params).unitId);
  return parsed.success ? parsed.data : null;
}

/** Current label and version, read through RLS. */
export async function GET(request: Request, context: { params: Promise<{ unitId: string }> }) {
  const [unitId, organizationId] = [await unitIdFrom(context), readOrganizationId(request)];
  if (!unitId || !organizationId) return editError("Choose a unit in your workspace.", 400);
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return editError("Sign in to edit this record.", 401);
  const { data, error } = await supabase.from("units").select("id,property_id,unit_code,row_version,archived_at")
    .eq("id", unitId).eq("organization_id", organizationId).maybeSingle();
  if (error) return editsUnavailable(error) ? editError("Editing is not available on this Crecy database yet.", 503) : editError(copy.failed, 422);
  if (!data) return editError(copy.notFound, 404);
  return editResponse({ unitId: data.id, propertyId: data.property_id, unitCode: data.unit_code, version: data.row_version,
    archived: Boolean(data.archived_at) });
}

export async function PATCH(request: Request, context: { params: Promise<{ unitId: string }> }) {
  const unitId = await unitIdFrom(context);
  if (!unitId) return editError("Choose a unit in your workspace.", 400);
  const parsed = unitLabelSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return editError(firstIssue(parsed.error, "Check the unit label."), 400);
  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey) return editError("A valid idempotency key is required.", 400);
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return editError("Sign in to edit this record.", 401);
  const input = parsed.data;
  const { data, error } = await supabase.rpc("update_unit_label", {
    p_organization_id: input.organizationId,
    p_unit_id: unitId,
    p_unit_code: input.unitCode,
    p_expected_version: input.expectedVersion,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) return mapEditError(error, copy);
  return editResponse(data);
}
