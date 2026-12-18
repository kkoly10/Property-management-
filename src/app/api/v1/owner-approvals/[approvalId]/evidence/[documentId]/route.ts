import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient, hasServerSupabaseCredential } from "@/lib/supabase/admin";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = z.object({ approvalId: z.uuid(), documentId: z.uuid() });
// The database releases storage coordinates only for a scan-clean evidence file on an approval addressed
// to the signed-in owner. Anything else in the payload is a server fault, never a reason to sign.
const releaseSchema = z.object({
  documentId: z.uuid(),
  versionId: z.uuid(),
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  storageBucket: z.literal("private-documents"),
  storagePath: z.string().min(1).max(1024),
});
const privateHeaders = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };
const signedUrlSeconds = 60;

function failure(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: privateHeaders });
}

export async function GET(_request: Request, { params }: { params: Promise<{ approvalId: string; documentId: string }> }) {
  const config = getPublicSupabaseConfig();
  if (!config) return failure(503, "Evidence files are unavailable.");

  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return failure(400, "This evidence link is not valid.");

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return failure(401, "Sign in to open this file.");
  if (!hasServerSupabaseCredential(config.url)) {
    return failure(503, "Evidence files require the server-side Supabase secret key.");
  }

  // The owner's own session authorizes the file, so auth.uid() is the signed-in owner.
  const { data, error } = await supabase.rpc("get_owner_approval_evidence_file", {
    p_approval_request_id: parsed.data.approvalId,
    p_document_id: parsed.data.documentId,
  });
  if (error) {
    const code = error.message ?? "";
    // One answer for every refusal: someone else's approval, an unattached file, or one not yet scanned.
    if (code.includes("OWNER_APPROVAL_EVIDENCE_NOT_FOUND")) return failure(404, "That file is not available.");
    if (code.includes("AUTHENTICATION_REQUIRED")) return failure(401, "Sign in to open this file.");
    return failure(502, "The file could not be prepared. Try again.");
  }
  const file = releaseSchema.safeParse(data);
  if (!file.success || file.data.documentId !== parsed.data.documentId.toLowerCase()) {
    return failure(502, "The file could not be prepared. Try again.");
  }

  try {
    const signed = await createAdminClient().storage
      .from(file.data.storageBucket)
      .createSignedUrl(file.data.storagePath, signedUrlSeconds, { download: file.data.fileName });
    if (signed.error || !signed.data) return failure(502, "The file could not be prepared. Try again.");
    return NextResponse.redirect(signed.data.signedUrl, { status: 303, headers: privateHeaders });
  } catch {
    return failure(502, "The file could not be prepared. Try again.");
  }
}
