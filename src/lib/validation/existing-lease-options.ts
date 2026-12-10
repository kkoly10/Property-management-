import { z } from "zod";

export const existingLeaseOptionKinds = ["properties", "units", "documents"] as const;
export type ExistingLeaseOptionKind = typeof existingLeaseOptionKinds[number];
export const existingLeaseOptionsPageSize = 25;

export const existingLeaseOptionsRequestSchema = z.strictObject({
  organizationId: z.uuid(),
  expectedActorId: z.uuid().optional(),
  kind: z.enum(existingLeaseOptionKinds),
  propertyId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  query: z.string().trim().max(80).optional(),
  afterId: z.uuid().optional(),
  selectedId: z.uuid().optional(),
}).refine(({ kind, propertyId, unitId }) => {
  if (kind === "properties") return !propertyId && !unitId;
  return Boolean(propertyId) && (kind === "documents" ? Boolean(unitId) : !unitId);
}, "Choose the property and unit for this list.");

export type ExistingLeaseOptionsInput<K extends ExistingLeaseOptionKind = ExistingLeaseOptionKind> =
  Omit<z.infer<typeof existingLeaseOptionsRequestSchema>, "organizationId" | "expectedActorId" | "kind"> & { kind: K };

const property = z.object({ id: z.uuid(), organizationId: z.uuid(), name: z.string(), currencyCode: z.enum(["USD", "CAD", "MXN"]) });
const unit = z.object({ id: z.uuid(), propertyId: z.uuid(), unitCode: z.string() });
const document = z.object({
  id: z.uuid(), versionId: z.uuid(), versionNumber: z.int().positive(), propertyId: z.uuid(), unitId: z.uuid().nullable(),
  title: z.string(), filename: z.string(),
});

export type LeasePropertyOption = z.infer<typeof property>;
export type LeaseUnitOption = z.infer<typeof unit>;
export type SignedLeaseDocumentOption = z.infer<typeof document>;

type ExistingLeaseOption = {
  properties: LeasePropertyOption;
  units: LeaseUnitOption;
  documents: SignedLeaseDocumentOption;
};

export function existingLeaseOptionId(option: ExistingLeaseOption[ExistingLeaseOptionKind]) {
  return "versionId" in option ? option.versionId : option.id;
}

export type ExistingLeaseOptionsPage<K extends ExistingLeaseOptionKind = ExistingLeaseOptionKind> = {
  items: ExistingLeaseOption[K][];
  total: number;
  nextId: string | null;
  selected: ExistingLeaseOption[K] | null;
  invalidCursor: boolean;
  scopeUnavailable: boolean;
};

function page<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item).max(existingLeaseOptionsPageSize), total: z.int().nonnegative(), nextId: z.uuid().nullable(),
    selected: item.nullable(), invalidCursor: z.boolean(), scopeUnavailable: z.boolean(),
  });
}

const pageSchemas = { properties: page(property), units: page(unit), documents: page(document) };

export function parseExistingLeaseOptionsPage<K extends ExistingLeaseOptionKind>(kind: K, data: unknown): ExistingLeaseOptionsPage<K> | null {
  const parsed = pageSchemas[kind].safeParse(data);
  return parsed.success ? parsed.data as ExistingLeaseOptionsPage<K> : null;
}
