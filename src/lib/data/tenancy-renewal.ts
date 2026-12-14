import type { createClient } from "@/lib/supabase/server";
import { scopedOptionPageSize } from "@/lib/validation/scoped-options";
import { renewalDocumentPage, type RenewalDocumentOptions } from "@/lib/validation/tenancy-renewal";

export async function getTenancyRenewalDocumentPage(
  supabase: Awaited<ReturnType<typeof createClient>>, organizationId: string, tenancyId: string, input: RenewalDocumentOptions = {},
) {
  try {
    const { data, error } = await supabase.rpc("get_tenancy_renewal_document_page", {
      p_organization_id: organizationId, p_tenancy_id: tenancyId, p_query: input.query ?? "",
      p_after_id: input.afterId ?? null, p_selected_id: input.selectedId ?? null, p_limit: scopedOptionPageSize,
    });
    if (error?.code === "P0002" || error?.code === "42501") return { mode: "forbidden" } as const;
    const result = renewalDocumentPage.safeParse(data);
    if (!error && result.success) return { mode: "ready", page: result.data } as const;
  } catch {
    // A failed options read can be retried from the existing renewal form.
  }
  return { mode: "unavailable" } as const;
}
