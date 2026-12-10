import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { importCommandsFor } from "@/lib/imports/commands";
import { commitImportSchema } from "@/lib/validation/imports";

export async function POST(request: Request, context: { params: Promise<{ importJobId: string }> }) {
  const parsed = commitImportSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "The validation receipt is invalid." }, { status: 400 });
  const { importJobId } = await context.params;
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return NextResponse.json({ error: "Sign in to commit imports." }, { status: 401 });
  const { data: job } = await supabase.from("import_jobs").select("import_type").eq("id", importJobId).maybeSingle();
  const commands = importCommandsFor(job?.import_type);
  if (!commands) return NextResponse.json({ error: "That import type cannot be committed." }, { status: 422 });
  const result = await supabase.rpc(commands.commit, {
    p_import_job_id: importJobId,
    p_expected_validation_hash: parsed.data.expectedValidationHash,
  });
  if (result.error || !result.data) {
    if (result.error?.message === "WORKSPACE_NEW_WORK_UNAVAILABLE") {
      return NextResponse.json({ error: "This workspace has stopped accepting new import commits. The validation receipt is still available." }, { status: 409 });
    }
    if (result.error?.message === "ASSISTED_IMPORT_APPROVAL_REQUIRED" || result.error?.message === "ASSISTED_IMPORT_STAGE_PROOF_CHANGED") {
      return NextResponse.json({ error: "A current workspace owner approval is required for this staged import. Open assisted implementation to review it." }, { status: 409 });
    }
    if (result.error?.message === "IMPORT_PLAN_UNAVAILABLE") {
      return NextResponse.json({ error: "A current plan with full import is required. The validation receipt is still available." }, { status: 402 });
    }
    if (result.error?.message === "ASSISTED_IMPORT_STAGE_BUSY" || result.error?.message === "IMPORT_COMMIT_BUSY") {
      return NextResponse.json({ error: "Another update is in progress. Retry the import after it finishes." }, { status: 409 });
    }
    const changed = result.error?.message.includes("HASH_CONFLICT");
    return NextResponse.json({ error: changed ? "The validation changed. Validate the file again." : "The import could not be committed." }, { status: changed ? 409 : 422 });
  }
  const response = result.data as { status: string; error?: string };
  if (response.status === "failed" && response.error === "OPENING_BALANCE_RESERVATION_RELEASED") {
    return NextResponse.json({ error: "A reservation in this file was released after validation. Update the file and validate again." }, { status: 409 });
  }
  if (response.status === "failed") return NextResponse.json({ error: response.error ?? "The atomic import failed without committing rows." }, { status: 409 });
  return NextResponse.json(response);
}
