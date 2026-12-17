import "server-only";

import { z } from "zod";
import type { OperatorOwnerStatementContext } from "@/lib/data/owner-statements";
import { createClient } from "@/lib/supabase/server";

const finalizedStatementsSchema = z.object({
  ownerName: z.string(),
  propertyName: z.string(),
  nextId: z.uuid().nullable(),
  items: z.array(z.object({
    statementSnapshotId: z.uuid(),
    periodStart: z.iso.date(),
    periodEnd: z.iso.date(),
    versionNumber: z.int().positive(),
    currencyCode: z.enum(["USD", "CAD", "MXN"]),
    netOwnerPositionMinor: z.int(),
    superseded: z.boolean(),
  })),
});

export async function getFinalizedOwnerStatementPage(
  scope: Pick<OperatorOwnerStatementContext, "organizationId" | "ownerEntityId" | "propertyId" | "accountingBookId">,
  afterId: string | null,
) {
  try {
    const client = await createClient();
    const { data, error } = await client.rpc("get_operator_finalized_owner_statement_page", {
      p_organization_id: scope.organizationId,
      p_owner_entity_id: scope.ownerEntityId,
      p_property_id: scope.propertyId,
      p_accounting_book_id: scope.accountingBookId,
      p_after_id: afterId,
      p_limit: 20,
    });
    if (error?.code === "22023" && error.message === "INVALID_FINALIZED_OWNER_STATEMENT_CURSOR") return { mode: "cursorUnavailable" } as const;
    if (error?.code === "42501" || (!error && data === null)) return { mode: "missing" } as const;
    if (error) return { mode: "unavailable" } as const;
    const parsed = finalizedStatementsSchema.safeParse(data);
    return parsed.success ? { mode: "ready" as const, ...parsed.data } : { mode: "unavailable" as const };
  } catch {
    return { mode: "unavailable" } as const;
  }
}
