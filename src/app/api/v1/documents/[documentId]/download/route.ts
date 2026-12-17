import { z } from "zod";
import { NextResponse } from "next/server";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: Request, context: { params: Promise<{ documentId: string }> }) {
  if (!getPublicSupabaseConfig()) return NextResponse.json({ error: "Document downloads are unavailable." }, { status: 503 });

  const { documentId } = await context.params;
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return NextResponse.json({ error: "Sign in to download documents." }, { status: 401 });

  const versionId = new URL(request.url).searchParams.get("versionId");
  if (versionId !== null && !z.uuid().safeParse(versionId).success) {
    return NextResponse.json({ error: "The document version is invalid." }, { status: 400 });
  }
  const versions = supabase.from("document_versions")
    .select("storage_bucket,storage_path,original_filename,upload_status")
    .eq("document_id", documentId)
    .eq("upload_status", "clean");
  const { data: version, error } = versionId
    ? await versions.eq("id", versionId).maybeSingle()
    : await versions.order("version_number", { ascending: false }).limit(1).maybeSingle();
  if (error || !version) return NextResponse.json({ error: "No scanned version is available." }, { status: 404 });

  const signed = await supabase.storage.from(version.storage_bucket).createSignedUrl(version.storage_path, 60, { download: version.original_filename });
  if (signed.error || !signed.data) return NextResponse.json({ error: "The private download could not be prepared." }, { status: 502 });
  return NextResponse.redirect(signed.data.signedUrl, 303);
}
