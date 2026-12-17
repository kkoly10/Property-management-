import "server-only";

import { z } from "zod";
import type { createClient } from "@/lib/supabase/server";

const receiptFile = z.object({
  id: z.uuid(),
  organization_id: z.uuid(),
  document_id: z.uuid(),
  upload_status: z.literal("clean"),
  mime_type: z.literal("application/pdf"),
  storage_bucket: z.literal("private-documents"),
  documents: z.object({
    organization_id: z.uuid(),
    property_id: z.uuid(),
    tenancy_id: z.uuid(),
    unit_id: z.uuid().nullable(),
    document_type: z.enum(["lease", "signed_lease"]),
  }),
});

export async function signedLeaseReceiptPdf(client: Awaited<ReturnType<typeof createClient>>, {
  organizationId, propertyId, tenancyId, unitId, versionId,
}: {
  organizationId: string; propertyId: string; tenancyId: string; unitId: string; versionId: string;
}): Promise<string | undefined> {
  try {
    const { data, error } = await client.from("document_versions")
      .select("id,organization_id,document_id,upload_status,mime_type,storage_bucket,documents!document_versions_document_id_fkey!inner(organization_id,property_id,tenancy_id,unit_id,document_type)")
      .eq("id", versionId).eq("organization_id", organizationId)
      .eq("upload_status", "clean").eq("mime_type", "application/pdf").eq("storage_bucket", "private-documents")
      .eq("documents.organization_id", organizationId).eq("documents.property_id", propertyId).eq("documents.tenancy_id", tenancyId)
      .in("documents.document_type", ["lease", "signed_lease"])
      .maybeSingle();
    const file = receiptFile.safeParse(error ? null : data);
    if (!file.success || file.data.id !== versionId || file.data.organization_id !== organizationId) return;
    const { documents: document } = file.data;
    if (document.organization_id !== organizationId || document.property_id !== propertyId || document.tenancy_id !== tenancyId
      || (document.unit_id !== null && document.unit_id !== unitId)) return;
    return `/api/v1/documents/${file.data.document_id}/download?versionId=${versionId}`;
  } catch {
    // A private file read failure must not prevent recovery of the existing receipt.
    return;
  }
}
