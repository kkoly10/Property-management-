import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

const english = {
  unavailableTitle: "Portal activation unavailable",
  unavailableDetail: "This invitation cannot be opened right now. Request a new invitation from your property team, or try the link again shortly.",
  title: "Activate your portal",
  description: "This invitation links your account to the resident or owner record your property team invited.",
  linkExpired: "Your sign-in link has expired or was already used. Your invitation is still here: sign in with the email address that received it to finish.",
  incomplete: "The invitation link is incomplete.",
  invitedEmail: "Sign in with the email address that received this invitation.",
  signInDetail: "Sign in with the email address that received this invitation. The invitation stays bound to that account.",
  signIn: "Sign in to continue",
  acceptDetail: "Accepting links this account to the resident or owner record your property team invited. They can revoke access later.",
  accept: "Accept invitation",
  accepting: "Activating…",
  residentActive: "Your resident portal is now active.",
  ownerActive: "Your owner portal is now active.",
  openHome: "Open your home",
  openOwnerPortal: "Open your owner portal",
  error: "The invitation could not be accepted.",
};

export const invitationCopy: Record<AuthEntryLocale, typeof english> = {
  "en-US": english,
  "es-MX": {
    unavailableTitle: "No se puede activar el portal en este momento",
    unavailableDetail: "No se puede abrir esta invitación en este momento. Solicita una nueva invitación al equipo que administra tu propiedad o vuelve a intentar con este enlace en unos minutos.",
    title: "Activa tu portal",
    description: "Esta invitación vincula tu cuenta al registro de residente o de propietario que tu equipo de administración seleccionó.",
    linkExpired: "Tu enlace de inicio de sesión venció o ya se usó. Tu invitación sigue disponible: inicia sesión con el correo electrónico que la recibió para terminar.",
    incomplete: "El enlace de invitación está incompleto.",
    invitedEmail: "Inicia sesión con el correo electrónico que recibió esta invitación.",
    signInDetail: "Inicia sesión con el correo electrónico que recibió esta invitación. La invitación está vinculada a esa cuenta.",
    signIn: "Iniciar sesión para continuar",
    acceptDetail: "Al aceptar, vinculas esta cuenta al registro de residente o de propietario que tu equipo de administración seleccionó. El equipo puede revocar el acceso más adelante.",
    accept: "Aceptar invitación",
    accepting: "Activando…",
    residentActive: "Tu portal de residente ya está activo.",
    ownerActive: "Tu portal de propietario ya está activo.",
    openHome: "Ir al inicio de tu portal",
    openOwnerPortal: "Abrir tu portal de propietario",
    error: "No se pudo aceptar la invitación.",
  },
};

export function invitationAcceptError(locale: AuthEntryLocale, body: { code?: unknown; error?: unknown } | null) {
  if (locale === "en-US") return typeof body?.error === "string" ? body.error : english.error;

  const copy = invitationCopy[locale];
  switch (body?.code) {
    case "AUTHENTICATION_REQUIRED":
    case "INVITATION_RECIPIENT_MISMATCH":
      return copy.invitedEmail;
    case "INVITATION_UNAVAILABLE":
    case "RELATIONSHIP_NOT_INVITED":
      return "La invitación venció o ya no está activa. Pide al equipo que administra tu propiedad que te envíe otra.";
    case "INVITATION_NOT_FOUND":
      return "No se encontró esta invitación.";
    case "INVALID_REQUEST":
      return "El enlace de invitación no es válido.";
    default:
      return copy.error;
  }
}
