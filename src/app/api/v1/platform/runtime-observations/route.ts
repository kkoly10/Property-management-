import { NextResponse } from "next/server";
import { getBusinessOverview } from "@/lib/data/platform-business";

const errorResponse = (error: string, status: number) => NextResponse.json({ error }, {
  status,
  headers: { "cache-control": "no-store" },
});

export async function GET() {
  const state = await getBusinessOverview();
  if (state.mode === "forbidden") return errorResponse("Platform administrator access is required.", 403);
  if (state.mode === "mfa_required") return errorResponse("Verify with your authenticator before downloading runtime observations.", 403);
  if (state.mode === "error") return errorResponse("The runtime observations could not be prepared.", 502);
  if (state.mode === "setup" || !state.overview.operations.runtime || !state.overview.generatedAt) {
    return errorResponse("Runtime observations are unavailable in this environment.", 503);
  }

  const { heartbeats, restrictedEvidenceScans } = state.overview.operations.runtime;
  const restricted = restrictedEvidenceScans && {
    readyCount: restrictedEvidenceScans.readyCount, oldestReadyAt: restrictedEvidenceScans.oldestReadyAt,
  };
  return NextResponse.json({
    generatedAt: state.overview.generatedAt,
    operations: { runtime: { heartbeats, restrictedEvidenceScans: restricted } },
  }, {
    headers: {
      "content-disposition": 'attachment; filename="crecy-runtime-observations.json"',
      "cache-control": "private, no-store",
    },
  });
}
