import { NextResponse } from "next/server";
import { z } from "zod";
import { getInspectionEvidenceOptionsPage } from "@/lib/data/inspection-evidence-options";
import { getOrganizationContext } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";
import { inspectionEvidenceOptionsRequestSchema } from "@/lib/validation/inspection-evidence-options";

const scope = z.object({ tenancyId: z.uuid(), inspectionId: z.uuid() });
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request, { params }: { params: Promise<z.input<typeof scope>> }) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return reply({ error: "Open the inspection in this workspace." }, 403);

  const ids = scope.safeParse(await params);
  const parsed = inspectionEvidenceOptionsRequestSchema.safeParse(await request.json().catch(() => null));
  if (!ids.success || !parsed.success) return reply({ error: "Check the inspection options and try again." }, 400);
  const { organizationId, ...input } = parsed.data;
  const context = await getOrganizationContext();
  if (context.state === "error") return reply({ error: "The workspace could not be loaded. Try again." }, 503);
  if (context.state !== "active" || context.active.organizationId !== organizationId) {
    return reply({ error: "Select the original workspace and reopen the inspection." }, 409);
  }

  const result = await getInspectionEvidenceOptionsPage(context.active.organizationId, ids.data.tenancyId, ids.data.inspectionId, input);
  if (result.mode === "ready") return reply(result);
  if (result.mode === "missing") return reply({ error: "Inspection unavailable." }, 404);
  return reply({ error: "Scanned versions could not be loaded.", requestId: result.requestId }, 503);
}
