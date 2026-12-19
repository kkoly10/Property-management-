import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient, hasServerSupabaseCredential } from "@/lib/supabase/admin";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { setStaffPhotoSchema, staffPhotoReceiptSchema } from "@/lib/validation/staff-photos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const membershipSchema = z.uuid();
// The database releases coordinates only for a scan-clean photo the signed-in person may see: a
// colleague in the same workspace, or a resident with a repair request assigned to this staff member.
const releaseSchema = z.object({
  documentId: z.uuid(),
  versionId: z.uuid(),
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(["image/png", "image/jpeg"]),
  storageBucket: z.literal("private-documents"),
  storagePath: z.string().min(1).max(1024),
});
const privateHeaders = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };
const signedUrlSeconds = 300;

function failure(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: privateHeaders });
}

export async function GET(_request: Request, { params }: { params: Promise<{ membershipId: string }> }) {
  const config = getPublicSupabaseConfig();
  if (!config) return failure(503, "Photos are unavailable.");
  const membershipId = membershipSchema.safeParse((await params).membershipId);
  if (!membershipId.success) return failure(400, "This photo link is not valid.");

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return failure(401, "Sign in to see this photo.");
  if (!hasServerSupabaseCredential(config.url)) return failure(503, "Photos require the server-side Supabase secret key.");

  const { data, error } = await supabase.rpc("get_staff_photo_file", { p_membership_id: membershipId.data });
  if (error) {
    const code = error.message ?? "";
    if (code.includes("STAFF_PHOTO_NOT_FOUND")) return failure(404, "That photo is not available.");
    if (code.includes("AUTHENTICATION_REQUIRED")) return failure(401, "Sign in to see this photo.");
    return failure(502, "The photo could not be prepared. Try again.");
  }
  const file = releaseSchema.safeParse(data);
  if (!file.success) return failure(502, "The photo could not be prepared. Try again.");
  try {
    const signed = await createAdminClient().storage.from(file.data.storageBucket).createSignedUrl(file.data.storagePath, signedUrlSeconds);
    if (signed.error || !signed.data) return failure(502, "The photo could not be prepared. Try again.");
    return NextResponse.redirect(signed.data.signedUrl, { status: 303, headers: privateHeaders });
  } catch {
    return failure(502, "The photo could not be prepared. Try again.");
  }
}

/** Sets your own photo (a document you uploaded for it), or takes a photo down with `documentId: null`. */
export async function PUT(request: Request, { params }: { params: Promise<{ membershipId: string }> }) {
  const membershipId = membershipSchema.safeParse((await params).membershipId);
  const parsed = setStaffPhotoSchema.safeParse(await request.json().catch(() => null));
  if (!membershipId.success || !parsed.success) return failure(400, "Choose a photo to save.");
  const idempotencyKey = request.headers.get("idempotency-key")?.trim();
  if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 200) return failure(400, "Use a valid idempotency key.");

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return failure(401, "Sign in to change your photo.");
  const { data, error } = await supabase.rpc("set_staff_profile_photo", {
    p_organization_id: parsed.data.organizationId,
    p_membership_id: membershipId.data,
    p_document_id: parsed.data.documentId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) {
    const code = error.message ?? "";
    if (code.includes("AUTHENTICATION_REQUIRED")) return failure(401, "Sign in to change your photo.");
    if (code.includes("STAFF_PHOTO_SCOPE_DENIED")) return failure(403, "You can change only your own photo.");
    if (code.includes("STAFF_MEMBER_NOT_FOUND")) return failure(404, "That staff member is not in this workspace.");
    if (code.includes("STAFF_PHOTO_REJECTED")) return failure(422, "That photo did not pass the safety check. Choose another.");
    if (code.includes("STAFF_PHOTO_NOT_USABLE")) return failure(422, "Upload the photo again, then save it.");
    if (code.includes("IDEMPOTENCY_CONFLICT") || code.includes("COMMAND_IN_PROGRESS")) return failure(409, "Your photo is already being saved.");
    return failure(500, "The photo could not be saved. Try again.");
  }
  const receipt = staffPhotoReceiptSchema.safeParse(data);
  if (!receipt.success) return failure(502, "The photo was saved, but the response was not readable. Refresh the page.");
  return NextResponse.json(receipt.data, { headers: privateHeaders });
}
