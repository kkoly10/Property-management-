import { z } from "zod";
import { editError, editResponse, editsUnavailable, mapEditError, readIdempotencyKey, readOrganizationId } from "@/lib/record-edits/http";
import { createClient } from "@/lib/supabase/server";
import { firstIssue, residentContactSchema } from "@/lib/validation/record-edits";

const copy = {
  notFound: "This resident is not in this workspace.",
  denied: "You do not manage residents at this property.",
  version: "These contact details changed in another session. Reload them before saving again.",
  failed: "The contact details could not be saved.",
  rules: [
    { sentinel: "RESIDENT_EMAIL_LOCKED", status: 409,
      message: "This resident signs in to the portal with their current email, so it cannot be changed here. You can still update their name and phone." },
    { sentinel: "INVALID_EMAIL", status: 422, message: "Enter a valid email address." },
    { sentinel: "INVALID_PHONE", status: 422, message: "Enter a phone number with its country code, like +1 202 555 0142." },
    { sentinel: "INVALID_RESIDENT_NAME", status: 422, message: "Enter a first and last name of up to 100 characters." },
  ],
} as const;

async function personIdFrom(context: { params: Promise<{ personId: string }> }) {
  const parsed = z.uuid().safeParse((await context.params).personId);
  return parsed.success ? parsed.data : null;
}

/** Current contact details, the version to edit against, and whether the email is locked by portal access. */
export async function GET(request: Request, context: { params: Promise<{ personId: string }> }) {
  const [personId, organizationId] = [await personIdFrom(context), readOrganizationId(request)];
  if (!personId || !organizationId) return editError("Choose a resident in your workspace.", 400);
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return editError("Sign in to edit this record.", 401);
  const { data, error } = await supabase.rpc("get_resident_contact", { p_organization_id: organizationId, p_person_id: personId });
  if (error || !data) {
    if (editsUnavailable(error)) return editError("Editing is not available on this Crecy database yet.", 503);
    return mapEditError(error, copy);
  }
  return editResponse(data);
}

export async function PATCH(request: Request, context: { params: Promise<{ personId: string }> }) {
  const personId = await personIdFrom(context);
  if (!personId) return editError("Choose a resident in your workspace.", 400);
  const parsed = residentContactSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return editError(firstIssue(parsed.error, "Check the contact details."), 400);
  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey) return editError("A valid idempotency key is required.", 400);
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return editError("Sign in to edit this record.", 401);
  const input = parsed.data;
  const { data, error } = await supabase.rpc("update_resident_contact", {
    p_organization_id: input.organizationId,
    p_person_id: personId,
    p_first_name: input.firstName,
    p_last_name: input.lastName,
    p_email: input.email || null,
    p_phone_e164: input.phone || null,
    p_expected_version: input.expectedVersion,
    p_idempotency_key: idempotencyKey,
  });
  if (error || !data) return mapEditError(error, copy);
  return editResponse(data);
}
