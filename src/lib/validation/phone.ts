import { z } from "zod";

const TEXTABLE = [/^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/, /^\+52[1-9][0-9]{9}$/];

/**
 * Normalizes what people type into +1XXXXXXXXXX (US and Canada) or +52XXXXXXXXXX (Mexico), or null.
 * Mirrors private.is_textable_phone, which checks again.
 */
export function normalizeMobileNumber(input: string): string | null {
  const trimmed = input.trim();
  const digits = trimmed.replace(/[^0-9]/g, "");
  let candidate: string;
  if (trimmed.startsWith("+")) candidate = `+${digits}`;
  else if (digits.length === 10) candidate = `+1${digits}`;
  else if (digits.length === 11 && digits.startsWith("1")) candidate = `+${digits}`;
  else return null;
  return TEXTABLE.some((pattern) => pattern.test(candidate)) ? candidate : null;
}

export const startPhoneVerificationSchema = z.object({
  phone: z.string().max(40).transform((value, context) => {
    const normalized = normalizeMobileNumber(value);
    if (!normalized) {
      context.addIssue({ code: "custom", message: "Enter a US, Canadian or Mexican mobile number." });
      return z.NEVER;
    }
    return normalized;
  }),
  consent: z.literal(true, { error: "Agree to receive text messages to continue." }),
});

export const confirmPhoneVerificationSchema = z.object({
  code: z.string().trim().regex(/^[0-9]{6}$/, "Enter the 6-digit code."),
});

export const smsStatusSchema = z.object({
  phoneLast4: z.string().nullable(),
  verified: z.boolean(),
  optedOut: z.boolean(),
  pendingLast4: z.string().nullable(),
});
export type SmsStatus = z.infer<typeof smsStatusSchema>;
