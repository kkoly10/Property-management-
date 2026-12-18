import { NextResponse } from "next/server";
import { getRentRoll } from "@/lib/data/rent-roll";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { agingToCsv, rentRollCsvFilename, rentRollToCsv } from "@/lib/rent-roll/csv";
import { createClient } from "@/lib/supabase/server";

const privateHeaders = { "cache-control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: privateHeaders });

/** Download the rent roll or the aging report as CSV. The database decides what the caller may see. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const view = url.searchParams.get("view");
  const organizationId = url.searchParams.get("organizationId");
  if ((view !== "rent-roll" && view !== "aging") || !organizationId) return fail("Choose the rent roll or the aging report.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return fail("Sign in to download this report.", 401);
  if ((await getActiveOrganizationId()) !== organizationId) return fail("Open the report in the selected workspace and download it again.", 409);

  const read = await getRentRoll(organizationId);
  if (read.mode === "denied") return fail("Finance access is required for this report.", 403);
  if (read.mode === "too_large") return fail("This workspace has more than 5,000 units. Contact support for this export.", 422);
  if (read.mode !== "ready") return fail("The report is temporarily unavailable.", 503);
  const csv = view === "aging" ? agingToCsv(read.report) : rentRollToCsv(read.report);
  return new NextResponse(csv, { status: 200, headers: {
    ...privateHeaders, "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${rentRollCsvFilename(view, read.report.generatedAt)}"`,
  } });
}
