import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

const english = {
  unavailableTitle: "Team invitation unavailable",
  unavailableDetail: "This invitation cannot be opened right now. Request a new invitation from whoever invited you, or try the link again shortly.",
  title: "Join the operator team",
  description: "This 72-hour invitation grants only the role, properties, and date range selected by the operator.",
  incomplete: "The invitation link is incomplete.",
  invitedEmail: "Sign in with the email address that received this invitation.",
  signInDetail: "Sign in with the email address that received this invitation. The invitation stays bound to that account.",
  signIn: "Sign in to continue",
  acceptDetail: "Accepting activates the assigned role, property scopes, access dates, and MFA requirement. The operator can suspend or revoke access later.",
  accept: "Accept staff invitation",
  accepting: "Activating…",
  active: "Your staff access is active.",
  openApp: "Open command center",
  error: "The invitation could not be accepted.",
};

export const staffInvitationCopy: Record<AuthEntryLocale, typeof english> = {
  "en-US": english,
  "es-MX": {
    unavailableTitle: "No se puede abrir la invitación al equipo",
    unavailableDetail: "Intenta abrir el enlace de nuevo en unos minutos o solicita otra invitación a la persona que te invitó.",
    title: "Únete al equipo de administración",
    description: "Esta invitación es válida durante 72 horas y te da acceso según el rol, las propiedades y las fechas que seleccionó la persona que te invitó.",
    incomplete: "El enlace de invitación está incompleto.",
    invitedEmail: "Inicia sesión con el correo electrónico que recibió esta invitación.",
    signInDetail: "Inicia sesión con el correo electrónico que recibió esta invitación. La invitación está vinculada a esa cuenta.",
    signIn: "Iniciar sesión para continuar",
    acceptDetail: "Al aceptar se activan el rol y el acceso asignados a las propiedades, con sus fechas y el requisito de autenticación de dos factores. La persona que administra el espacio de trabajo puede suspender o revocar tu acceso.",
    accept: "Aceptar invitación al equipo",
    accepting: "Activando…",
    active: "Tu acceso al equipo está activo.",
    openApp: "Abrir el centro de operaciones",
    error: "No se pudo aceptar la invitación.",
  },
};

export function staffInvitationAcceptError(locale: AuthEntryLocale, body: { code?: unknown; error?: unknown } | null) {
  if (locale === "en-US") return typeof body?.error === "string" ? body.error : english.error;

  const copy = staffInvitationCopy[locale];
  switch (body?.code) {
    case "AUTHENTICATION_REQUIRED":
    case "INVITATION_RECIPIENT_MISMATCH":
      return copy.invitedEmail;
    case "INVITATION_UNAVAILABLE":
      return "Esta invitación venció o ya no está activa.";
    case "STAFF_INVITATION_WORKSPACE_CLOSED":
      return "Este espacio de trabajo ya no admite invitaciones al equipo.";
    case "MFA_REQUIRED":
      return "Verifica tu identidad con la autenticación de dos factores para continuar.";
    case "INVALID_REQUEST":
      return "El enlace de invitación no es válido.";
    default:
      return copy.error;
  }
}
