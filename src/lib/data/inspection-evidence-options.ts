import "server-only";

import { createClient } from "@/lib/supabase/server";
import { parseInspectionEvidenceOptionsPage, type InspectionEvidenceOptionsInput,
  type InspectionEvidenceOptionsPage } from "@/lib/validation/inspection-evidence-options";
import { scopedOptionPageSize } from "@/lib/validation/scoped-options";

type InspectionEvidenceOptionsResult =
  | ({ mode: "ready" } & InspectionEvidenceOptionsPage)
  | { mode: "missing" }
  | { mode: "error"; requestId: string };

export async function getInspectionEvidenceOptionsPage(organizationId: string, tenancyId: string, inspectionId: string,
  input: InspectionEvidenceOptionsInput): Promise<InspectionEvidenceOptionsResult> {
  try {
    const { data, error } = await (await createClient()).rpc("get_condition_inspection_evidence_page", {
      p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId,
      p_query: input.query?.trim() || null, p_after_version_id: input.afterId ?? null,
      p_selected_version_id: input.selectedId ?? null, p_limit: scopedOptionPageSize,
    });
    if (error?.code === "P0002" || error?.code === "42501" || error?.code === "28000") return { mode: "missing" };
    if (!error) {
      const result = parseInspectionEvidenceOptionsPage(data);
      if (result && (!result.selected || result.selected.versionId === input.selectedId)
        && (!result.invalidCursor || input.afterId)) return { mode: "ready", ...result };
    }
  } catch {
    // Report the failed read without returning partial options.
  }
  return { mode: "error", requestId: crypto.randomUUID() };
}
