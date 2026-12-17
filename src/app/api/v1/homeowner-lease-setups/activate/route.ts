import { z } from "zod";
import {
  activateLeaseSetupSchema, leaseActivationActorHeader, leaseActivationReceiptHeader,
  leaseActivationRejectionHeader, leaseActivationRevision,
} from "@/lib/validation/homeowner-lease";
import { leaseRequestClient, leaseReply, leaseDatabaseError, requiresJson } from "@/lib/api/homeowner-lease";
import { leaseActivationResultSchema } from "@/lib/homeowner/lease-state";

export async function POST(request: Request) {
  const expectedActor = request.headers.get(leaseActivationActorHeader);
  function markRejection(response: Response) {
    if (expectedActor !== null && response.status >= 400 && response.status < 500) {
      response.headers.set(leaseActivationRejectionHeader, "true");
    }
    return response;
  }
  if (requiresJson(request)) return markRejection(leaseReply({ error: "Submit confirmation as JSON." }, 415));
  const parsed = activateLeaseSetupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return markRejection(leaseReply({ error: "Confirm the signed agreement and opening position for this saved revision." }, 400));
  const client = await leaseRequestClient(parsed.data.organizationId);
  if (client.error) return markRejection(client.error);
  if (expectedActor !== null && (!z.uuid().safeParse(expectedActor).success || expectedActor !== client.actorId)) {
    return markRejection(leaseReply({ error: "Sign in as the original operator to finish this rental." }, 401));
  }
  const { data, error } = await client.supabase.rpc("activate_homeowner_lease_episode", {
    p_organization_id: parsed.data.organizationId, p_unit_id: parsed.data.unitId, p_setup_id: parsed.data.setupId,
    p_expected_revision: parsed.data.expectedRevision, p_opening_confirmed: parsed.data.openingConfirmed,
    p_agreement_confirmed: parsed.data.agreementConfirmed,
  });
  if (error) return markRejection(leaseDatabaseError(error));
  if (expectedActor !== null && !leaseActivationResultSchema.safeParse(data).success) {
    return leaseReply({ error: "The result could not be confirmed. Check the saved setup or retry the same request." }, 502);
  }
  const response = leaseReply(data, 201);
  if (expectedActor !== null) response.headers.set(leaseActivationReceiptHeader, leaseActivationRevision(parsed.data));
  return response;
}
