import { NextResponse } from "next/server";
import { z } from "zod";
import { ownerReviewActorHeader } from "@/app/app/owners/review-actor-header";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";

export async function checkOwnerReviewScope(request: Request, actorId: string, organizationId: string) {
  const header = request.headers.get(ownerReviewActorHeader);
  if (header === null) return null;

  const expectedActor = z.uuid().safeParse(header);
  if (!expectedActor.success) return NextResponse.json({ error: "Reopen this owner form before continuing." }, { status: 400 });
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return NextResponse.json({ error: "Open this owner form in Crecy before continuing." }, { status: 403 });

  if (expectedActor.data !== actorId || organizationId !== await getActiveOrganizationId()) {
    return NextResponse.json({ code: "REVIEW_SCOPE_CHANGED", error: "The signed-in account or workspace changed. Return to the original account and workspace to continue." }, { status: 409 });
  }
  return null;
}
