import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { audienceForRelationshipType } from "@/lib/notifications/sender";
import { renderNotification } from "@/lib/notifications/templates";
import type { ClaimedNotificationJob } from "@/lib/validation/notification-worker";

/**
 * Renders a claimed push or text job the way the email worker renders its twin. A document delivery's
 * portal comes from the delivery row, scoped by organization because this client bypasses row security.
 */
export async function renderClaimedJob(supabase: SupabaseClient, job: ClaimedNotificationJob) {
  let audience = null as ReturnType<typeof audienceForRelationshipType>;
  const deliveryId = job.payload.documentDeliveryId;
  if (job.templateCode === "document_delivered" && typeof deliveryId === "string" && job.organizationId) {
    const { data: delivery } = await supabase.from("document_deliveries").select("recipient_relationship_type")
      .eq("id", deliveryId).eq("organization_id", job.organizationId).maybeSingle();
    audience = audienceForRelationshipType(delivery?.recipient_relationship_type);
  }
  return renderNotification({ templateCode: job.templateCode, locale: job.locale, payload: job.payload, audience });
}
