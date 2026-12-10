import "server-only";

import { createClient } from "@/lib/supabase/server";
import { parseManagementAgreementOptionsPage, type ManagementAgreementOptionsInput, type ManagementAgreementOptionsPage,
  type ManagementAgreementOptionsScope } from "@/lib/validation/management-agreement-options";
import { scopedOptionPageSize } from "@/lib/validation/scoped-options";

type ManagementAgreementOptionsResult = ({ mode: "ready" } & ManagementAgreementOptionsPage)
  | { mode: "missing" } | { mode: "forbidden" } | { mode: "error"; requestId: string };

export async function getManagementAgreementOptionsPage(scope: ManagementAgreementOptionsScope,
  input: ManagementAgreementOptionsInput): Promise<ManagementAgreementOptionsResult> {
  try {
    const { data, error } = await (await createClient()).rpc("get_management_agreement_evidence_options_page", {
      p_organization_id: scope.organizationId, p_property_id: scope.propertyId, p_owner_entity_id: scope.ownerId, p_book_id: scope.bookId,
      p_query: input.query?.trim() || null, p_after_version_id: input.afterId ?? null,
      p_selected_version_id: input.selectedId ?? null, p_limit: scopedOptionPageSize,
    });
    if (error?.code === "P0002") return { mode: "missing" };
    if (error?.code === "42501" || error?.code === "23514" || error?.code === "28000") return { mode: "forbidden" };
    if (!error) {
      const result = parseManagementAgreementOptionsPage(data);
      if (result && (!result.selected || result.selected.id === input.selectedId)
        && (!result.invalidCursor || input.afterId)) return { mode: "ready", ...result };
    }
  } catch {
    // No partial choice is safe without the exact scoped page.
  }
  return { mode: "error", requestId: crypto.randomUUID() };
}
