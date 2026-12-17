import { z } from "zod";
import { scopedOptionPageSchema, type ScopedOptionPage } from "./scoped-options";

export const managementAgreementOptionsScope = z.object({
  organizationId: z.uuid(), propertyId: z.uuid(), ownerId: z.uuid(), bookId: z.uuid(),
});
export type ManagementAgreementOptionsScope = z.infer<typeof managementAgreementOptionsScope>;

const inputSchema = z.object({ query: z.string().trim().max(100).optional(), afterId: z.uuid().optional(), selectedId: z.uuid().optional() });
export type ManagementAgreementOptionsInput = z.infer<typeof inputSchema>;
export const managementAgreementOptionsRequest = z.strictObject({
  ...managementAgreementOptionsScope.omit({ ownerId: true }).shape, ...inputSchema.shape,
});

const option = z.object({
  id: z.uuid(), documentId: z.uuid(), title: z.string(), filename: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ManagementAgreementOption = z.infer<typeof option>;
export type ManagementAgreementOptionsPage = ScopedOptionPage<ManagementAgreementOption>;

const page = scopedOptionPageSchema(option).omit({ scopeUnavailable: true });

export function parseManagementAgreementOptionsPage(value: unknown): ManagementAgreementOptionsPage | null {
  const parsed = page.safeParse(value);
  if (!parsed.success) return null;
  const { items, total, nextId, invalidCursor } = parsed.data;
  if (total < items.length || (nextId && nextId !== items.at(-1)?.id) || (invalidCursor && (items.length || nextId))) return null;
  return { ...parsed.data, scopeUnavailable: false };
}
