import type { ExistingLeaseOptionKind, ExistingLeaseOptionsInput, ExistingLeaseOptionsPage } from "@/lib/validation/existing-lease-options";
import { queueRecordId } from "@/lib/data/queue-cursor";

export type LeaseSources = { propertyId: string; unitId: string; signedDocumentVersionId: string };
export type LeaseSourceRequest = { propertyId?: string | null; unitId?: string | null; versionId?: string | null };
export type ReadLeaseSourcePage = <K extends ExistingLeaseOptionKind>(input: ExistingLeaseOptionsInput<K>) => Promise<ExistingLeaseOptionsPage<K> | null>;
export type LeaseSourcePages = { [K in ExistingLeaseOptionKind]: ExistingLeaseOptionsPage<K> | null };

export function leaseSourceRequest(query: { propertyId?: unknown; unitId?: unknown; versionId?: unknown }): LeaseSourceRequest {
  return {
    propertyId: query.propertyId === undefined ? undefined : queueRecordId(query.propertyId),
    unitId: query.unitId === undefined ? undefined : queueRecordId(query.unitId),
    versionId: query.versionId === undefined ? undefined : queueRecordId(query.versionId),
  };
}

export async function resolveLeaseSources(
  properties: LeaseSourcePages["properties"],
  requested: LeaseSourceRequest,
  read: ReadLeaseSourcePage,
) {
  const pages: LeaseSourcePages = { properties, units: null, documents: null };
  const sources: LeaseSources = { propertyId: "", unitId: "", signedDocumentVersionId: "" };
  const pinnedProperty = requested.propertyId !== undefined || requested.unitId !== undefined || requested.versionId !== undefined;
  if (!properties || properties.scopeUnavailable) return { pages, sources, issue: "Lease properties are unavailable in this workspace." };
  const property = pinnedProperty ? properties.selected : properties.items[0];
  if (pinnedProperty && (!requested.propertyId || property?.id !== requested.propertyId)) {
    return { pages, sources, issue: "The requested property is unavailable. Choose a property to continue." };
  }
  if (!property) return { pages, sources, issue: null };

  sources.propertyId = property.id;
  pages.units = await read({ kind: "units", propertyId: property.id, selectedId: requested.unitId ?? undefined });
  if (!pages.units || pages.units.scopeUnavailable) return { pages, sources, issue: "Lease units are unavailable for the selected property." };
  if (requested.unitId === undefined && requested.versionId === undefined) return { pages, sources, issue: null };
  const unit = pages.units.selected;
  if (!requested.unitId || unit?.id !== requested.unitId) {
    return { pages, sources, issue: "The requested unit is unavailable. Choose a unit to continue." };
  }

  sources.unitId = unit.id;
  pages.documents = await read({ kind: "documents", propertyId: property.id, unitId: unit.id, selectedId: requested.versionId ?? undefined });
  if (!pages.documents || pages.documents.scopeUnavailable) return { pages, sources, issue: "Signed lease versions are unavailable for the selected unit." };
  if (requested.versionId === undefined) return { pages, sources, issue: null };
  const document = pages.documents.selected;
  if (!requested.versionId || document?.versionId !== requested.versionId) {
    return { pages, sources, issue: "The requested signed PDF version is unavailable. Choose the current scanned version." };
  }
  sources.signedDocumentVersionId = document.versionId;
  return { pages, sources, issue: null };
}
