import "server-only";

import { z } from "zod";
import { getPaymentConnectionWorkspace, type PaymentConnectionStatus } from "@/lib/data/payment-connections";
import { hasStripeConnectConfiguration } from "@/lib/stripe/connect";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export type PaymentSetupStatus = Exclude<PaymentConnectionStatus, "enabled"> | "review";

const bookSchema = z.object({ id: z.uuid(), organization_id: z.uuid(), operating_entity_id: z.uuid() });

export async function getProfessionalPaymentSetup(organizationId: string, accountingBookId: string) {
  if (!getPublicSupabaseConfig()) return { mode: "none" } as const;
  try {
    const client = await createClient();
    const { data, error } = await client.from("accounting_books").select("id,organization_id,operating_entity_id")
      .eq("organization_id", organizationId).eq("id", accountingBookId).eq("status", "open").maybeSingle();
    if (error) return { mode: error.code === "42501" ? "none" : "unavailable" } as const;
    if (!data) return { mode: "none" } as const;
    const parsed = bookSchema.safeParse(data);
    if (!parsed.success) return { mode: "unavailable" } as const;
    const book = parsed.data;
    if (book.organization_id !== organizationId || book.id !== accountingBookId) {
      return { mode: "unavailable" } as const;
    }

    const workspace = await getPaymentConnectionWorkspace(organizationId);
    if (workspace.mode === "error") return { mode: "unavailable" } as const;
    if (workspace.mode !== "ready") return { mode: "none" } as const;
    const targets = workspace.items.filter((item) => item.organizationId === organizationId && item.operatingEntityId === book.operating_entity_id);
    if (targets.length === 0) return { mode: "none" } as const;
    if (targets.length !== 1) return { mode: "unavailable" } as const;
    const [target] = targets;
    if (target.status === "enabled" && target.chargesEnabled && target.payoutsEnabled) return { mode: "none" } as const;

    const status: PaymentSetupStatus = target.status === "enabled" ? "review" : target.status;
    return { mode: "ready", target: { organizationId, operatingEntityId: target.operatingEntityId,
      entityDisplayName: target.entityDisplayName, status, stripeConfigured: hasStripeConnectConfiguration() } } as const;
  } catch {
    return { mode: "unavailable" } as const;
  }
}
