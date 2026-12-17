import { getActiveOrganizationId } from "@/lib/organization/context";

export async function workOrderReviewContextMatches({ organizationId, expectedActorId }: {
  organizationId: string;
  expectedActorId?: string;
}, actorId: string) {
  if (!expectedActorId) return true;
  return expectedActorId === actorId && organizationId === await getActiveOrganizationId();
}
