import { z } from "zod";
import { scopedOptionPageSchema, scopedOptionRequestFields } from "./scoped-options";

const { organizationId, query, afterId, selectedId } = scopedOptionRequestFields;

export const inspectionEvidenceOptionsRequestSchema = z.strictObject({ organizationId, query, afterId, selectedId });
export type InspectionEvidenceOptionsInput = Omit<z.infer<typeof inspectionEvidenceOptionsRequestSchema>, "organizationId">;

const option = z.object({ versionId: z.uuid(), title: z.string(), version: z.int().positive(), filename: z.string() });
export type InspectionEvidenceOption = z.infer<typeof option>;

const page = scopedOptionPageSchema(option).omit({ scopeUnavailable: true }).extend({ canAttach: z.boolean() });
export type InspectionEvidenceOptionsPage = z.infer<typeof page> & { scopeUnavailable: boolean };

export function parseInspectionEvidenceOptionsPage(data: unknown): InspectionEvidenceOptionsPage | null {
  const parsed = page.safeParse(data);
  if (!parsed.success) return null;
  const { canAttach, items, total, nextId, selected, invalidCursor } = parsed.data;
  if (total < items.length || (nextId && nextId !== items.at(-1)?.versionId)
    || (invalidCursor && (items.length || nextId)) || (!canAttach && (total || selected))) return null;
  return { ...parsed.data, scopeUnavailable: !canAttach };
}
