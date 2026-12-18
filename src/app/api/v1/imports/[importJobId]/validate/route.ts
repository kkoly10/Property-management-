import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { importCommandsFor } from "@/lib/imports/commands";
import { unconvertedMoneyMapping } from "@/lib/imports/money";
import { validateImportSchema } from "@/lib/validation/imports";

export async function POST(request: Request, context: { params: Promise<{ importJobId: string }> }) {
  const parsed = validateImportSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Map every required portfolio column." }, { status: 400 });
  const { importJobId } = await context.params;
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return NextResponse.json({ error: "Sign in to validate imports." }, { status: 401 });
  const { data: job } = await supabase.from("import_jobs").select("import_type,sourceHeaders:summary->sourceHeaders").eq("id", importJobId).maybeSingle();
  const commands = importCommandsFor(job?.import_type);
  if (!commands) return NextResponse.json({ error: "That import type cannot be validated." }, { status: 422 });
  // Amounts were converted to minor units only in the money columns recognized at upload. Any other
  // column still holds the operator's text, which the command would read as cents.
  const headers = Array.isArray(job?.sourceHeaders) ? job.sourceHeaders.filter((header): header is string => typeof header === "string") : [];
  const unconverted = unconvertedMoneyMapping(job?.import_type ?? "", headers, parsed.data.mapping);
  if (unconverted) return NextResponse.json({ error: unconverted }, { status: 400 });
  const result = await supabase.rpc(commands.validate, {
    p_import_job_id: importJobId,
    p_mapping: parsed.data.mapping,
    p_options: parsed.data.options,
  });
  if (result.error || !result.data) {
    const denied = result.error?.message.includes("DENIED");
    return NextResponse.json({ error: denied ? "Organization-wide property access is required." : "Validation could not complete." }, { status: denied ? 403 : 422 });
  }
  return NextResponse.json(result.data);
}
