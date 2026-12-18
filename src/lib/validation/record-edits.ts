import { z } from "zod";
import { normalizePhoneE164 } from "@/lib/phone";

/** Request bodies for the record edit routes. Each edit carries the version it was made against. */

const expectedVersion = z.int().min(1);
const optionalText = (max: number) => z.string().trim().max(max).optional().default("");

export const idempotencyKeySchema = z.string().trim().min(8).max(200);

export const residentContactSchema = z.object({
  organizationId: z.uuid(),
  firstName: z.string().trim().min(1, "Enter a first name.").max(100),
  lastName: z.string().trim().min(1, "Enter a last name.").max(100),
  email: z.union([z.literal(""), z.email("Enter a valid email address.").max(254)]).optional().default(""),
  phone: z.string().trim().max(32).optional().default("").transform((value, ctx) => {
    const normalized = normalizePhoneE164(value);
    if (normalized == null) {
      ctx.addIssue({ code: "custom", message: "Enter a 10-digit US/Canada number or an international number with +country code." });
      return z.NEVER;
    }
    return normalized;
  }),
  expectedVersion,
}).strict();

export const propertyDetailsSchema = z.object({
  organizationId: z.uuid(),
  name: z.string().trim().min(1, "Enter a property name.").max(160),
  addressLine1: z.string().trim().min(1, "Enter the street address.").max(200),
  addressLine2: optionalText(200),
  locality: optionalText(120),
  subdivisionCode: optionalText(20),
  postalCode: optionalText(20),
  expectedVersion,
}).strict();

export const unitLabelSchema = z.object({
  organizationId: z.uuid(),
  unitCode: z.string().trim().min(1, "Enter a unit label.").max(80),
  expectedVersion,
}).strict();

export type ResidentContactInput = z.infer<typeof residentContactSchema>;
export type PropertyDetailsInput = z.infer<typeof propertyDetailsSchema>;
export type UnitLabelInput = z.infer<typeof unitLabelSchema>;

/** The first field error of a failed parse, for the 400 body. */
export function firstIssue(error: z.ZodError, fallback: string) {
  return error.issues.find((issue) => issue.message && !issue.message.startsWith("Invalid"))?.message ?? fallback;
}
