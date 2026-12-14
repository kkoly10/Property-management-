import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { queueRecordId } from "@/lib/data/queue-cursor";

type OwnershipSetupScope = { organizationId: string; propertyId: string };

export function parseOwnershipSetupScope(params: { setupWorkspace?: unknown; setupProperty?: unknown }) {
  if (params.setupWorkspace === undefined && params.setupProperty === undefined) return { mode: "none" } as const;
  const organizationId = queueRecordId(params.setupWorkspace)?.toLowerCase();
  const propertyId = queueRecordId(params.setupProperty)?.toLowerCase();
  if (!organizationId || !propertyId) return { mode: "invalid" } as const;
  return { mode: "exact", organizationId, propertyId } as const;
}

export function ownershipSetupHref(path: string, scope: OwnershipSetupScope, locale: AuthEntryLocale) {
  const query = new URLSearchParams({ setupWorkspace: scope.organizationId, setupProperty: scope.propertyId });
  if (locale === "es-MX") query.set("lang", locale);
  return `${path}?${query.toString()}`;
}
