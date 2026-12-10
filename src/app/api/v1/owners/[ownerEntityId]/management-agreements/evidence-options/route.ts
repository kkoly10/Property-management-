import { NextResponse } from "next/server";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getManagementAgreementOptionsPage } from "@/lib/data/management-agreement-options";
import { getOrganizationContext } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";
import { managementAgreementOptionsRequest } from "@/lib/validation/management-agreement-options";

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request, { params }: { params: Promise<{ ownerEntityId: string }> }) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const expectedOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== expectedOrigin) return reply({ error: "Open management agreements in this workspace." }, 403);

  const ownerId = queueRecordId((await params).ownerEntityId);
  const body = managementAgreementOptionsRequest.safeParse(await request.json().catch(() => null));
  if (!ownerId || !body.success) return reply({ error: "Check the agreement options and try again." }, 400);
  const { organizationId, propertyId, bookId, ...input } = body.data;
  const context = await getOrganizationContext();
  if (context.state === "error") return reply({ error: "The workspace could not be loaded. Try again." }, 503);
  if (context.state !== "active" || context.active.organizationId !== organizationId) {
    return reply({ error: "Select the original workspace and reopen management agreements." }, 409);
  }

  const result = await getManagementAgreementOptionsPage({ organizationId, propertyId, ownerId, bookId }, input);
  if (result.mode === "ready") return reply(result);
  if (result.mode === "missing") return reply({ error: "Management agreement options are unavailable." }, 404);
  if (result.mode === "forbidden") return reply({ error: "Management agreement options are unavailable." }, 403);
  return reply({ error: "Management agreement options could not be loaded.", requestId: result.requestId }, 503);
}
