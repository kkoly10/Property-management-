import "server-only";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { paymentReviewActorHeader } from "@/lib/validation/finance";

export async function paymentReviewIssue(request: Request, actorId: string, organizationId: string, key: string | null) {
  const reviewed = request.headers.get(paymentReviewActorHeader);
  if (reviewed === null) return null;
  const expected = z.uuid().safeParse(reviewed);
  if (!expected.success || !z.uuid().safeParse(key).success) return "invalid";
  if (expected.data !== actorId) return "changed";
  const context = await getOrganizationContext();
  if (context.state === "error") return "unavailable";
  return context.state === "active" && context.active.organizationId === organizationId ? null : "changed";
}
