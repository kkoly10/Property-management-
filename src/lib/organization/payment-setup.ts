import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { queueRecordId } from "@/lib/data/queue-cursor";

type PaymentSetupScope = { organizationId: string; operatingEntityId: string };

export function parsePaymentSetupScope(params: { workspace?: unknown; entity?: unknown }) {
  if (params.workspace === undefined && params.entity === undefined) return { mode: "none" } as const;
  const organizationId = queueRecordId(params.workspace)?.toLowerCase();
  const operatingEntityId = queueRecordId(params.entity)?.toLowerCase();
  if (!organizationId || !operatingEntityId) return { mode: "invalid" } as const;
  return { mode: "exact", organizationId, operatingEntityId } as const;
}

export function paymentSetupHref(scope: PaymentSetupScope, locale: AuthEntryLocale, stripe?: "return" | "refresh") {
  const query = new URLSearchParams({ workspace: scope.organizationId, entity: scope.operatingEntityId });
  if (locale === "es-MX") query.set("lang", locale);
  if (stripe) query.set("stripe", stripe);
  return `/settings/payments?${query.toString()}`;
}
