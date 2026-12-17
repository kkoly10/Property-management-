"use server";

import { z } from "zod";
import type { DeliveryRecipient } from "@/lib/data/documents";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";

const recipients = z.array(z.object({
  relationshipType: z.enum(["resident_person", "owner_entity"]),
  relationshipId: z.uuid(),
  label: z.string(),
  kind: z.enum(["Resident", "Owner"]),
  hasEmail: z.boolean(),
}));

export async function getScopedDocumentDeliveryRecipients(documentVersionId: string): Promise<DeliveryRecipient[] | null> {
  if (!queueRecordId(documentVersionId)) return [];
  try {
    const organizationId = await getActiveOrganizationId();
    if (!organizationId) return [];
    const { data, error } = await (await createClient()).rpc("get_scoped_document_delivery_recipients", {
      p_organization_id: organizationId, p_document_version_id: documentVersionId,
    });
    return error ? null : recipients.parse(data);
  } catch {
    return null;
  }
}
