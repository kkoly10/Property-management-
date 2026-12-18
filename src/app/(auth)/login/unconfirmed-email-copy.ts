import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

/**
 * What a person sees when their password is right but their email address was never confirmed.
 *
 * Supabase reports `email_not_confirmed` only after the password has been checked, so saying so does
 * not reveal whether an address has an account to someone who does not already know the password.
 * Telling them "the email or password is incorrect" sent people to reset a password that was fine.
 */
export const UNCONFIRMED_EMAIL_COPY: Record<AuthEntryLocale, { title: string; message: string; action: string }> = {
  "en-US": {
    title: "Confirm your email first",
    message: "Your email address hasn't been confirmed yet. Open the confirmation email we sent you, or get a new sign-in link by email.",
    action: "Email me a sign-in link",
  },
  "es-MX": {
    title: "Primero confirma tu correo electrónico",
    message: "Aún no confirmas tu correo electrónico. Abre el mensaje de confirmación que te enviamos o pide un nuevo enlace de acceso por correo.",
    action: "Envíame un enlace de acceso",
  },
};
