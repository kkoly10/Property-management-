import { z } from "zod";
import { hasScopedOptionParents, scopedOptionPageSchema, scopedOptionPageSize, scopedOptionRequestFields,
  type ScopedOptionInput, type ScopedOptionKind, type ScopedOptionPage,
} from "./scoped-options";

export type ExistingLeaseOptionKind = ScopedOptionKind;
export const existingLeaseOptionsPageSize = scopedOptionPageSize;

export const existingLeaseOptionsRequestSchema = z.strictObject({
  ...scopedOptionRequestFields,
  expectedActorId: z.uuid().optional(),
}).refine(hasScopedOptionParents, "Choose the property and unit for this list.");

export type ExistingLeaseOptionsInput<K extends ExistingLeaseOptionKind = ExistingLeaseOptionKind> = ScopedOptionInput<K>;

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

export type ExistingLeaseOptionsPage<K extends ExistingLeaseOptionKind = ExistingLeaseOptionKind> = ScopedOptionPage<ExistingLeaseOption[K]>;

const pageSchemas = { properties: scopedOptionPageSchema(property), units: scopedOptionPageSchema(unit), documents: scopedOptionPageSchema(document) };

export function parseExistingLeaseOptionsPage<K extends ExistingLeaseOptionKind>(kind: K, data: unknown): ExistingLeaseOptionsPage<K> | null {
  const parsed = pageSchemas[kind].safeParse(data);
  return parsed.success ? parsed.data as ExistingLeaseOptionsPage<K> : null;
}
