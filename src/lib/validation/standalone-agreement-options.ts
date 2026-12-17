import { z } from "zod";
import { hasScopedOptionParents, scopedOptionPageSchema, scopedOptionRequestFields,
  type ScopedOptionInput, type ScopedOptionKind, type ScopedOptionPage,
} from "./scoped-options";

export const standaloneAgreementOptionsRequestSchema = z.strictObject(scopedOptionRequestFields)
  .refine(hasScopedOptionParents, "Choose the property and rental for this list.");

export type StandaloneAgreementOptionKind = ScopedOptionKind;
export type StandaloneAgreementOptionsInput<K extends ScopedOptionKind = ScopedOptionKind> = ScopedOptionInput<K>;

const property = z.object({ id: z.uuid(), name: z.string() });
const unit = z.object({ id: z.uuid(), code: z.string(), propertyId: z.uuid(), property: z.string() });
const document = z.object({ id: z.uuid(), documentId: z.uuid(), propertyId: z.uuid(), unitId: z.uuid().nullable(),
  title: z.string(), version: z.int().positive(), filename: z.string() });

type StandaloneAgreementOption = { properties: z.infer<typeof property>; units: z.infer<typeof unit>; documents: z.infer<typeof document> };
export type StandaloneAgreementOptionsPage<K extends ScopedOptionKind = ScopedOptionKind> = ScopedOptionPage<StandaloneAgreementOption[K]>;

const pageSchemas = { properties: scopedOptionPageSchema(property), units: scopedOptionPageSchema(unit), documents: scopedOptionPageSchema(document) };

export function parseStandaloneAgreementOptionsPage<K extends ScopedOptionKind>(kind: K, data: unknown): StandaloneAgreementOptionsPage<K> | null {
  const result = pageSchemas[kind].safeParse(data);
  return result.success ? result.data as StandaloneAgreementOptionsPage<K> : null;
}
