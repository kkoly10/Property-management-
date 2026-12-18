import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createAdminClient, hasServerSupabaseCredential } from "@/lib/supabase/admin";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = z.object({ requestId: z.uuid(), documentId: z.uuid() });
// The database releases coordinates only for a scan-clean photo on a request the signed-in staff member
// may read. Only an image is ever signed; anything else in the payload is a server fault.
const releaseSchema = z.object({
  documentId: z.uuid(),
  versionId: z.uuid(),
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(["image/png", "image/jpeg"]),
  storageBucket: z.literal("private-documents"),
  storagePath: z.string().min(1).max(1024),
});
const privateHeaders = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };
const signedUrlSeconds = 60;

function failure(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: privateHeaders });
}

// Opens one resident photo for staff. The signed URL is inline (no download), so the same address works
// as an <img> source and as a link that opens the photo in a new tab.
export async function GET(_request: Request, { params }: { params: Promise<{ requestId: string; documentId: string }> }) {
  const config = getPublicSupabaseConfig();
  if (!config) return failure(503, "Photos are unavailable.");

  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return failure(400, "This photo link is not valid.");

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return failure(401, "Sign in to open this photo.");
  const organizationId = await getActiveOrganizationId();
  if (!organizationId) return failure(404, "That photo is not available.");
  if (!hasServerSupabaseCredential(config.url)) return failure(503, "Photos require the server-side Supabase secret key.");

  const { data, error } = await supabase.rpc("get_maintenance_request_photo_file", {
    p_organization_id: organizationId,
    p_request_id: parsed.data.requestId,
    p_document_id: parsed.data.documentId,
  });
  if (error) {
    const code = error.message ?? "";
    // One answer for every refusal: another workspace, no maintenance access, another request, not yet scanned.
    if (code.includes("MAINTENANCE_PHOTO_NOT_FOUND") || code.includes("ORGANIZATION_SCOPE_DENIED")) {
      return failure(404, "That photo is not available.");
    }
    if (code.includes("AUTHENTICATION_REQUIRED")) return failure(401, "Sign in to open this photo.");
    return failure(502, "The photo could not be prepared. Try again.");
  }
  const file = releaseSchema.safeParse(data);
  if (!file.success || file.data.documentId !== parsed.data.documentId.toLowerCase()) {
    return failure(502, "The photo could not be prepared. Try again.");
  }

  try {
    const signed = await createAdminClient().storage.from(file.data.storageBucket).createSignedUrl(file.data.storagePath, signedUrlSeconds);
    if (signed.error || !signed.data) return failure(502, "The photo could not be prepared. Try again.");
    return NextResponse.redirect(signed.data.signedUrl, { status: 303, headers: privateHeaders });
  } catch {
    return failure(502, "The photo could not be prepared. Try again.");
  }
}
