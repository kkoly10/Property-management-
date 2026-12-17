import "server-only";
import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { isDocumentDeliveryAvailable } from "@/lib/documents/signing";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";

const registerRowSchema = z.object({
  id: z.uuid(), versionId: z.uuid(), title: z.string(), documentType: z.string(), propertyId: z.uuid().nullable(),
  source: z.string(), status: z.string(), createdAt: z.string(), versionNumber: z.number().int().positive(),
  originalFilename: z.string(), mimeType: z.string(), sizeBytes: z.number().int().nonnegative(),
  uploadStatus: z.enum(["quarantined", "scanning", "clean", "rejected", "deleted"]), canManage: z.boolean(),
  scanFailure: z.object({ reasonCode: z.string().nullable(), retryJobId: z.uuid().nullable() }).nullish(),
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

const recipientDeliveryPageSchema = z.object({
  items: z.array(z.object({
    deliveryId: z.uuid(),
    organizationId: z.uuid(),
    deliveredAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    status: z.string(),
    signatureRequested: z.boolean(),
    activeRelationship: z.boolean(),
    title: z.string(),
    documentType: z.string(),
    documentStatus: z.string().nullable(),
    versionNumber: z.number().int().positive().nullable(),
    sha256Hex: z.string().nullable(),
    uploadStatus: z.string().nullable(),
    acknowledgements: z.array(z.object({ type: z.string(), acknowledgedAt: z.string() })),
    signature: z.object({ signatureId: z.uuid(), verificationCode: z.string(), signedAt: z.string() }).nullable(),
  })),
  total: count.nullable(),
  nextId: z.uuid().nullable(),
  invalidCursor: z.boolean(),
});

export type RecipientDocumentDeliveriesState = {
  mode: "setup" | "ready" | "error";
  items: RecipientDocumentDelivery[];
  total: number | null;
  afterId: string | null;
  nextId: string | null;
  isExact: boolean;
  invalidCursor: boolean;
  requestId?: string;
};

export async function getRecipientDocumentDeliveries(
  relationshipType: DeliveryRecipient["relationshipType"],
  query: { after?: string | string[]; delivery?: string | string[] } = {},
): Promise<RecipientDocumentDeliveriesState> {
  const isExact = query.delivery !== undefined;
  const afterId = queueCursorId(query.after, relationshipType);
  const deliveryId = queueRecordId(query.delivery);
  const invalidCursor = query.after !== undefined && (!afterId || isExact);
  const empty = { items: [], total: null, afterId, nextId: null, isExact, invalidCursor };

  if (!getPublicSupabaseConfig()) {
    if (isExact || invalidCursor || afterId) return { ...empty, mode: "setup", invalidCursor: invalidCursor || Boolean(afterId) };
    return {
      ...empty,
      mode: "setup",
      total: 1,
      items: [{
        deliveryId: "preview-delivery", organizationId: "20000000-0000-4000-8000-000000000002",
        downloadable: false, signatureRequested: true, signable: true,
        title: "Signed lease — Unit 101", documentType: "signed_lease",
        versionNumber: 1, sha256Hex: "a".repeat(64), deliveredAt: new Date().toISOString(), status: "delivered",
        acknowledgements: [], signature: null,
      }],
    };
  }
  if (invalidCursor || (isExact && !deliveryId)) return { ...empty, mode: "ready" };

  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError) throw authError;
    if (!auth.user) return { ...empty, mode: "ready", total: isExact ? null : 0 };

    const { data, error } = await supabase.rpc("get_recipient_document_delivery_page", {
      p_relationship_type: relationshipType,
      p_after_id: afterId,
      p_delivery_id: deliveryId,
      p_limit: 25,
    });
    if (error) throw error;

    const page = recipientDeliveryPageSchema.parse(data);
    const items = page.items.map(({
      expiresAt, activeRelationship, documentStatus, uploadStatus, ...item
    }): RecipientDocumentDelivery => {
      const isClean = uploadStatus === "clean";
      const available = isDocumentDeliveryAvailable(item.status, expiresAt);
      return {
        ...item,
        downloadable: isClean && (available || Boolean(item.signature)),
        signable: item.signatureRequested && available && isClean && !item.signature && activeRelationship
          && documentStatus === "active" && !item.acknowledgements.some((ack) => ack.type === "declined"),
      };
    });
    return { ...empty, ...page, mode: "ready", items };
  } catch {
    return { ...empty, mode: "error", requestId: crypto.randomUUID() };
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
