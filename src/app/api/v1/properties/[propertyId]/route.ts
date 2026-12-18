import { z } from "zod";
import { editError, editResponse, editsUnavailable, mapEditError, readIdempotencyKey, readOrganizationId } from "@/lib/record-edits/http";
import { createClient } from "@/lib/supabase/server";
import { firstIssue, propertyDetailsSchema } from "@/lib/validation/record-edits";

const copy = {
  notFound: "This property is not in this workspace.",
  denied: "You do not manage this property.",
  version: "This property changed in another session. Reload its details before saving again.",
  failed: "The property details could not be saved.",
  rules: [
    { sentinel: "PROPERTY_ARCHIVED", status: 422, message: "Archived properties cannot be edited." },
    { sentinel: "INVALID_PROPERTY_NAME", status: 422, message: "Enter a property name of up to 160 characters." },
    { sentinel: "INVALID_PROPERTY_ADDRESS", status: 422, message: "Enter a street address, and keep each address line within its length limit." },
  ],
} as const;

async function propertyIdFrom(context: { params: Promise<{ propertyId: string }> }) {
  const parsed = z.uuid().safeParse((await context.params).propertyId);
  return parsed.success ? parsed.data : null;
}

/** Current name, address and version, read through RLS. */
export async function GET(request: Request, context: { params: Promise<{ propertyId: string }> }) {
  const [propertyId, organizationId] = [await propertyIdFrom(context), readOrganizationId(request)];
  if (!propertyId || !organizationId) return editError("Choose a property in your workspace.", 400);
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return editError("Sign in to edit this record.", 401);
  const { data, error } = await supabase.from("properties")
    .select("id,name,address_line1,address_line2,locality,subdivision_code,postal_code,country_code,version,archived_at")
    .eq("id", propertyId).eq("organization_id", organizationId).maybeSingle();
  if (error) return editsUnavailable(error) ? editError("Editing is not available on this Crecy database yet.", 503) : editError(copy.failed, 422);
  if (!data) return editError(copy.notFound, 404);
  return editResponse({
    propertyId: data.id, name: data.name, addressLine1: data.address_line1, addressLine2: data.address_line2 ?? "",
    locality: data.locality ?? "", subdivisionCode: data.subdivision_code ?? "", postalCode: data.postal_code ?? "",
    countryCode: data.country_code, version: data.version, archived: Boolean(data.archived_at),
  });
}

export async function PATCH(request: Request, context: { params: Promise<{ propertyId: string }> }) {
  const propertyId = await propertyIdFrom(context);
  if (!propertyId) return editError("Choose a property in your workspace.", 400);
  const parsed = propertyDetailsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return editError(firstIssue(parsed.error, "Check the property details."), 400);
  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey) return editError("A valid idempotency key is required.", 400);
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return editError("Sign in to edit this record.", 401);
  const input = parsed.data;
  const { data, error } = await supabase.rpc("update_property_details", {
    p_organization_id: input.organizationId,
    p_property_id: propertyId,
    p_name: input.name,
    p_address_line1: input.addressLine1,
    p_address_line2: input.addressLine2 || null,
    p_locality: input.locality || null,
    p_subdivision_code: input.subdivisionCode || null,
    p_postal_code: input.postalCode || null,
    p_expected_version: input.expectedVersion,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) return mapEditError(error, copy);
  return editResponse(data);
}
