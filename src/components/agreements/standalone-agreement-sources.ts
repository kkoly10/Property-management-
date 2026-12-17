import { queueRecordId } from "@/lib/data/queue-cursor";
import type {
  StandaloneAgreementOptionKind, StandaloneAgreementOptionsInput, StandaloneAgreementOptionsPage,
} from "@/lib/validation/standalone-agreement-options";

export type StandaloneAgreementSelection = { propertyId?: unknown; unitId?: unknown; versionId?: unknown };
export type AgreementSourceIds = { propertyId: string; unitId: string; versionId: string };
type SourcePages = { [K in StandaloneAgreementOptionKind]: StandaloneAgreementOptionsPage<K> | null };
export type ReadAgreementSourcePage = <K extends StandaloneAgreementOptionKind>(
  input: StandaloneAgreementOptionsInput<K>,
) => Promise<StandaloneAgreementOptionsPage<K> | null>;

export function standaloneAgreementSourceRequest(selection?: StandaloneAgreementSelection) {
  return {
    propertyId: sourceId(selection?.propertyId), unitId: sourceId(selection?.unitId), versionId: sourceId(selection?.versionId),
  };
}

function sourceId(value: unknown) {
  return value === undefined ? undefined : queueRecordId(value);
}

export async function resolveStandaloneAgreementSources(
  properties: NonNullable<SourcePages["properties"]>,
  requested: ReturnType<typeof standaloneAgreementSourceRequest>,
  read: ReadAgreementSourcePage,
) {
  const pages: SourcePages = { properties, units: null, documents: null };
  const sources: AgreementSourceIds = { propertyId: "", unitId: "", versionId: "" };
  if (properties.scopeUnavailable) return { pages, sources, issue: "Agreement properties are unavailable in this workspace." };
  if (Object.values(requested).every((id) => id === undefined)) return { pages, sources, issue: null };
  if (!requested.propertyId || properties.selected?.id !== requested.propertyId) {
    return { pages, sources, issue: "The requested property is unavailable. Choose a property to continue." };
  }

  sources.propertyId = requested.propertyId;
  pages.units = await read({ kind: "units", propertyId: sources.propertyId, selectedId: requested.unitId ?? undefined });
  if (!pages.units || pages.units.scopeUnavailable) return { pages, sources, issue: "Rentals are unavailable for the selected property." };
  if (requested.unitId === undefined && requested.versionId === undefined) return { pages, sources, issue: null };
  if (!requested.unitId || pages.units.selected?.id !== requested.unitId) {
    return { pages, sources, issue: "The requested rental is unavailable. Choose a rental to continue." };
  }

  sources.unitId = requested.unitId;
  pages.documents = await read({ kind: "documents", propertyId: sources.propertyId, unitId: sources.unitId, selectedId: requested.versionId ?? undefined });
  if (!pages.documents || pages.documents.scopeUnavailable) return { pages, sources, issue: "Agreement PDF versions are unavailable for the selected rental." };
  if (requested.versionId === undefined) return { pages, sources, issue: null };
  if (!requested.versionId || pages.documents.selected?.id !== requested.versionId) {
    return { pages, sources, issue: "The requested agreement PDF version is unavailable. Choose the current scanned version." };
  }
  sources.versionId = requested.versionId;
  return { pages, sources, issue: null };
}
