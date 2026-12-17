import { z } from "zod";

export const scopedOptionKinds = ["properties", "units", "documents"] as const;
export type ScopedOptionKind = typeof scopedOptionKinds[number];
export const scopedOptionPageSize = 25;

export const scopedOptionRequestFields = {
  organizationId: z.uuid(),
  kind: z.enum(scopedOptionKinds),
  propertyId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  query: z.string().trim().max(80).optional(),
  afterId: z.uuid().optional(),
  selectedId: z.uuid().optional(),
};

export type ScopedOptionInput<K extends ScopedOptionKind = ScopedOptionKind> = {
  kind: K;
  propertyId?: string;
  unitId?: string;
  query?: string;
  afterId?: string;
  selectedId?: string;
};

export function hasScopedOptionParents({ kind, propertyId, unitId }: ScopedOptionInput) {
  if (kind === "properties") return !propertyId && !unitId;
  return Boolean(propertyId) && (kind === "documents" ? Boolean(unitId) : !unitId);
}

export type ScopedOptionPage<Item> = {
  items: Item[];
  total: number;
  nextId: string | null;
  selected: Item | null;
  invalidCursor: boolean;
  scopeUnavailable: boolean;
};

export function scopedOptionPageSchema<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item).max(scopedOptionPageSize), total: z.int().nonnegative(), nextId: z.uuid().nullable(),
    selected: item.nullable(), invalidCursor: z.boolean(), scopeUnavailable: z.boolean(),
  });
}
