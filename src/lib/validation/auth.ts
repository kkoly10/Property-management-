import { z } from "zod";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

const newPassword = z.string().min(10, "Use at least 10 characters.");

export const signupSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: newPassword,
  customerPath: z.enum(["property_manager", "self_managing"]).default("property_manager"),
});

function accountEntrySchemas(locale: AuthEntryLocale) {
  const copy = AUTH_ENTRY_COPY[locale];
  const email = z.email(copy.invalidEmail);
  const next = z.string().optional();
  return {
    loginSchema: z.object({ email, password: z.string().min(1, copy.enterPassword), next }),
    signInLinkSchema: z.object({ email, next }),
    passwordRecoveryRequestSchema: z.object({ email }),
    passwordResetSchema: z.object({
      flowId: z.uuid(),
      password: z.string().min(10, copy.passwordLength),
      confirmPassword: z.string(),
    }).refine(({ password, confirmPassword }) => password === confirmPassword, {
      path: ["confirmPassword"],
      message: copy.passwordMismatch,
    }),
  };
}

export const authEntrySchemas = { "en-US": accountEntrySchemas("en-US"), "es-MX": accountEntrySchemas("es-MX") };
export const { loginSchema, signInLinkSchema, passwordRecoveryRequestSchema, passwordResetSchema } = authEntrySchemas["en-US"];

export type SignupInput = z.infer<typeof signupSchema>;
export type SignInLinkInput = z.infer<typeof signInLinkSchema>;
