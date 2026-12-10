import "server-only";
import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { isDocumentDeliveryAvailable } from "@/lib/documents/signing";

const registerRowSchema = z.object({
  id: z.uuid(), versionId: z.uuid(), title: z.string(), documentType: z.string(), propertyId: z.uuid().nullable(),
  source: z.string(), status: z.string(), createdAt: z.string(), versionNumber: z.number().int().positive(),
  originalFilename: z.string(), mimeType: z.string(), sizeBytes: z.number().int().nonnegative(),
  uploadStatus: z.enum(["quarantined", "scanning", "clean", "rejected", "deleted"]), canManage: z.boolean(),
});

const count = z.number().int().nonnegative();
const registerPageSchema = z.object({
  items: z.array(registerRowSchema), nextId: z.uuid().nullable(), invalidCursor: z.boolean(),
  summary: z.object({ stored: count, clean: count, pending: count, rejected: count }),
});

export const documentRegisterViews = ["all", "clean", "pending", "rejected"] as const;
type DocumentRegisterView = typeof documentRegisterViews[number];
export type DocumentCenterItem = z.infer<typeof registerRowSchema> & { propertyName: string | null };

/**
 * Someone an operator can deliver a document to. Delivery is gated on an ACTIVE user_relationship
 * (portal access), so this list is exactly the residents and owners who have accepted their invitation —
 * a resident who was invited but has not accepted cannot yet receive a delivery, and is omitted.
 * `relationshipId` is the id `deliver_document` matches: the person id for a resident, the owner-entity
 * id for an owner.
 */
export type DeliveryRecipient = {
  relationshipType: "resident_person" | "owner_entity";
  relationshipId: string;
  label: string;
  kind: "Resident" | "Owner";
  hasEmail: boolean;
};

export type DocumentCenterState = {
  mode: "setup" | "ready" | "error";
  organizationId: string | null;
  properties: Array<{ id: string; name: string }>;
  documents: DocumentCenterItem[];
  summary: z.infer<typeof registerPageSchema>["summary"];
  nextId: string | null;
  invalidCursor: boolean;
  recipients: DeliveryRecipient[];
  requestId?: string;
};

export type RecipientDocumentDelivery = {
  deliveryId: string;
  organizationId: string;
  downloadable: boolean;
  signatureRequested: boolean;
  signable: boolean;
  title: string;
  documentType: string;
  versionNumber: number | null;
  sha256Hex: string | null;
  deliveredAt: string | null;
  status: string;
  acknowledgements: Array<{ type: string; acknowledgedAt: string }>;
  signature: { signatureId: string; verificationCode: string; signedAt: string } | null;
};

export type RecipientDocumentDeliveriesState = {
  mode: "setup" | "ready" | "error";
  items: RecipientDocumentDelivery[];
  requestId?: string;
};

function firstOf<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export async function getRecipientDocumentDeliveries(relationshipType: DeliveryRecipient["relationshipType"]): Promise<RecipientDocumentDeliveriesState> {
  if (!getPublicSupabaseConfig()) {
    return {
      mode: "setup",
      items: [{
        deliveryId: "preview-delivery", organizationId: "20000000-0000-4000-8000-000000000002",
        downloadable: false, signatureRequested: true, signable: true,
        title: "Signed lease — Unit 101", documentType: "signed_lease",
        versionNumber: 1, sha256Hex: "a".repeat(64), deliveredAt: new Date().toISOString(), status: "delivered",
        acknowledgements: [], signature: null,
      }],
    };
  }

  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return { mode: "ready", items: [] };
    const [deliveries, relationships] = await Promise.all([supabase
      .from("document_deliveries")
      // document_versions has two FKs to documents (a single-column document_id FK and a
      // composite organization_id+document_id FK), so the embed must name the FK explicitly
      // or PostgREST returns PGRST201 ("more than one relationship was found").
      .select("id,organization_id,recipient_relationship_id,delivered_at,status,expires_at,signature_requested_at,document_version_id,document_versions(version_number,sha256_hex,upload_status,documents!document_versions_document_id_fkey(title,document_type,status)),document_acknowledgements(acknowledgement_type,acknowledged_at),document_signatures(id,verification_code,signed_at)")
      .eq("recipient_user_id", auth.user.id)
      .eq("recipient_relationship_type", relationshipType)
      .order("delivered_at", { ascending: false }), supabase
      .from("user_relationships")
      .select("organization_id,relationship_id")
      .eq("user_id", auth.user.id)
      .eq("relationship_type", relationshipType)
      .eq("status", "active")]);
    const { data, error } = deliveries;
    if (error) throw error;
    const activeRelationshipKeys = new Set((relationships.data ?? []).map(
      (relationship) => `${relationship.organization_id}:${relationship.relationship_id}`,
    ));

    const items: RecipientDocumentDelivery[] = (data ?? []).map((delivery) => {
      const version = firstOf(delivery.document_versions as never);
      const document = version ? firstOf((version as { documents?: unknown }).documents as never) : null;
      const acknowledgements = (Array.isArray(delivery.document_acknowledgements) ? delivery.document_acknowledgements : [])
        .map((ack: { acknowledgement_type: string; acknowledged_at: string }) => ({ type: ack.acknowledgement_type, acknowledgedAt: ack.acknowledged_at }));
      const signatureRow = firstOf(delivery.document_signatures as never) as { id?: string; verification_code?: string; signed_at?: string } | null;
      const signature = signatureRow?.id
        ? { signatureId: signatureRow.id, verificationCode: signatureRow.verification_code ?? "", signedAt: signatureRow.signed_at ?? "" }
        : null;
      const isClean = (version as { upload_status?: string } | null)?.upload_status === "clean";
      const downloadableDelivery = isDocumentDeliveryAvailable(delivery.status, delivery.expires_at);
      const activeRelationship = activeRelationshipKeys.has(`${delivery.organization_id}:${delivery.recipient_relationship_id}`);
      const signatureRequested = Boolean(delivery.signature_requested_at);
      return {
        deliveryId: delivery.id as string,
        organizationId: delivery.organization_id as string,
        downloadable: isClean && (downloadableDelivery || Boolean(signature)),
        signatureRequested,
        signable: signatureRequested && downloadableDelivery && isClean && !signature && activeRelationship
          && (document as { status?: string } | null)?.status === "active"
          && !acknowledgements.some((ack) => ack.type === "declined"),
        title: (document as { title?: string } | null)?.title ?? "Delivered document",
        documentType: (document as { document_type?: string } | null)?.document_type ?? "document",
        versionNumber: (version as { version_number?: number } | null)?.version_number ?? null,
        sha256Hex: (version as { sha256_hex?: string } | null)?.sha256_hex ?? null,
        deliveredAt: (delivery.delivered_at as string | null) ?? null,
        status: delivery.status as string,
        acknowledgements,
        signature,
      };
    });
    return { mode: "ready", items };
  } catch {
    return { mode: "error", items: [], requestId: crypto.randomUUID() };
  }
}

/**
 * The document centre for ONE organization.
 *
 * This previously computed `organizationId` from `organizations.order(created_at).limit(1)` while
 * listing `properties` and `documents` completely unscoped — so an operator in two organizations saw a
 * merged document list attached to an upload form bound to only one of them. The organization is now
 * supplied by the caller and every query is filtered by it.
 */
export async function getDocumentCenterState(
  organizationId: string | null,
  view: DocumentRegisterView,
  afterId: string | null,
  documentId: string | null,
): Promise<DocumentCenterState> {
  if (!getPublicSupabaseConfig()) {
    const documents: DocumentCenterItem[] = [{
        id: "preview-document-clean", versionId: "preview-version-clean", title: "Resident pet policy", documentType: "policy",
        propertyName: "Maple Court", propertyId: "30000000-0000-4000-8000-000000000003", source: "operator_supplied", status: "active",
        createdAt: new Date().toISOString(), versionNumber: 1, originalFilename: "pet-policy.pdf",
        mimeType: "application/pdf", sizeBytes: 116_820, uploadStatus: "clean", canManage: true,
      }, {
        id: "preview-document", versionId: "preview-version", title: "Maple Court signed lease", documentType: "signed_lease",
        propertyName: "Maple Court", propertyId: "30000000-0000-4000-8000-000000000003", source: "operator_supplied", status: "active",
        createdAt: new Date().toISOString(), versionNumber: 1, originalFilename: "maple-court-lease.pdf",
        mimeType: "application/pdf", sizeBytes: 482_310, uploadStatus: "quarantined", canManage: true,
      }];
    return {
      mode: "setup", organizationId: "20000000-0000-4000-8000-000000000002",
      properties: [{ id: "30000000-0000-4000-8000-000000000003", name: "Maple Court" }],
      documents: afterId || documentId ? [] : documents.filter(({ uploadStatus }) => view === "all"
        || uploadStatus === view || (view === "pending" && uploadStatus === "quarantined")),
      summary: { stored: 2, clean: 1, pending: 1, rejected: 0 }, nextId: null, invalidCursor: Boolean(afterId),
      recipients: [
        { relationshipType: "resident_person", relationshipId: "preview-resident-1", label: "Jordan Rivera", kind: "Resident", hasEmail: true },
        { relationshipType: "owner_entity", relationshipId: "preview-owner-1", label: "Maple Court Holdings LLC", kind: "Owner", hasEmail: true },
      ],
    };
  }

  const unavailable = (requestId?: string): DocumentCenterState => ({
    mode: "error", organizationId: null, properties: [], documents: [], recipients: [],
    summary: { stored: 0, clean: 0, pending: 0, rejected: 0 }, nextId: null, invalidCursor: false, requestId,
  });
  if (!organizationId) return unavailable();

  try {
    const supabase = await createClient();
    const [propertyResult, registerResult] = await Promise.all([
      supabase.from("properties").select("id,name").eq("organization_id", organizationId).order("name"),
      supabase.rpc("get_operator_document_register_page", {
        p_organization_id: organizationId, p_view: view, p_after_id: afterId, p_document_id: documentId, p_limit: 25,
      }),
    ]);
    if (propertyResult.error || registerResult.error) throw propertyResult.error ?? registerResult.error;
    const register = registerPageSchema.parse(registerResult.data);
    const properties = propertyResult.data ?? [];
    const propertyNames = new Map(properties.map((property) => [property.id, property.name]));

    // Recipients an operator can deliver to: everyone with an ACTIVE portal relationship. A resident who
    // was invited but has not accepted has no active row here, so cannot yet be delivered to.
    const relationships = await supabase
      .from("user_relationships")
      .select("relationship_type,relationship_id")
      .eq("organization_id", organizationId)
      .in("relationship_type", ["resident_person", "owner_entity"])
      .eq("status", "active");
    if (relationships.error) throw relationships.error;
    const personIds = (relationships.data ?? []).filter((row) => row.relationship_type === "resident_person").map((row) => row.relationship_id);
    const ownerIds = (relationships.data ?? []).filter((row) => row.relationship_type === "owner_entity").map((row) => row.relationship_id);
    const peopleResult = personIds.length
      ? await supabase.from("people").select("id,first_name,last_name,email").in("id", personIds)
      : { data: [], error: null };
    if (peopleResult.error) throw peopleResult.error;
    const ownerResult = ownerIds.length
      ? await supabase.rpc("get_operator_owner_document_recipients", { p_organization_id: organizationId })
      : { data: [], error: null };
    if (ownerResult.error) throw ownerResult.error;
    const peopleById = new Map((peopleResult.data ?? []).map((person) => [person.id, person]));
    const ownersById = new Map(((ownerResult.data ?? []) as { id: string; display_name: string; has_email: boolean }[]).map((owner) => [owner.id, owner]));
    const recipients: DeliveryRecipient[] = [];
    const seenRecipients = new Set<string>();
    for (const relationship of relationships.data ?? []) {
      const key = `${relationship.relationship_type}:${relationship.relationship_id}`;
      if (seenRecipients.has(key)) continue;
      seenRecipients.add(key);
      if (relationship.relationship_type === "resident_person") {
        const person = peopleById.get(relationship.relationship_id);
        if (!person) continue;
        recipients.push({ relationshipType: "resident_person", relationshipId: relationship.relationship_id, label: `${person.first_name} ${person.last_name}`.trim(), kind: "Resident", hasEmail: Boolean(person.email) });
      } else {
        const owner = ownersById.get(relationship.relationship_id);
        if (!owner) continue;
        recipients.push({ relationshipType: "owner_entity", relationshipId: relationship.relationship_id, label: owner.display_name, kind: "Owner", hasEmail: owner.has_email });
      }
    }
    recipients.sort((left, right) => left.label.localeCompare(right.label));

    return {
      mode: "ready",
      organizationId,
      properties,
      recipients,
      summary: register.summary, nextId: register.nextId, invalidCursor: register.invalidCursor,
      documents: register.items.map((document) => ({
        ...document, propertyName: document.propertyId ? propertyNames.get(document.propertyId) ?? "Property" : null,
      })),
    };
  } catch {
    return unavailable(crypto.randomUUID());
  }
}
