"use server";

import { getOperatorWriteOffOptions } from "@/lib/data/finance";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";

export async function readWriteOffChargePage(rawTenancyId: string, rawAfterId: string | null) {
  const tenancyId = queueRecordId(rawTenancyId);
  const afterId = queueRecordId(rawAfterId);
  if (!tenancyId || (rawAfterId !== null && !afterId)) return null;
  const organizationId = await getActiveOrganizationId();
  const page = await getOperatorWriteOffOptions(organizationId, tenancyId, afterId);
  if (page.mode !== "ready" || page.unavailable) return null;
  return { charges: page.charges, nextId: page.nextId, total: page.total };
}
