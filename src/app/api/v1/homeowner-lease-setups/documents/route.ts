import { z } from "zod";
import { leaseRequestClient, leaseReply, leaseDatabaseError, requiresJson } from "@/lib/api/homeowner-lease";
import { leaseSetupTargetSchema } from "@/lib/validation/homeowner-lease";

const requestSchema = leaseSetupTargetSchema.extend({
  setupId: z.uuid().nullable(),
  query: z.string().trim().max(100),
  afterId: z.uuid().nullable(),
});

export async function POST(request: Request) {
  if (requiresJson(request)) return leaseReply({ error: "Submit the document search as JSON." }, 415);
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return leaseReply({ error: "Check the rental and the document search." }, 400);
  const { organizationId, unitId, setupId, query, afterId } = parsed.data;
  const client = await leaseRequestClient(organizationId);
  if (client.error) return client.error;
  const { data, error } = await client.supabase.rpc("get_lease_setup_document_page", {
    p_organization_id: organizationId, p_unit_id: unitId, p_setup_id: setupId,
    p_query: query, p_after_document_id: afterId, p_limit: 25,
  });
  return error ? leaseDatabaseError(error) : leaseReply(data);
}
