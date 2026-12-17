import { AUTH_ENTRY_COPY } from "./entry-copy";
import type { AuthEntryLocale } from "./entry-locale";
import { GROWTH_TRIAL_DAYS } from "@/lib/billing/trial";
import type { CountryPricing, PriceBook } from "@/lib/marketing/pricing";

const spanishPriceBooks: Record<PriceBook, string> = { US: "Estados Unidos", CA: "Canadá", MX: "México" };

const english = {
  landlordHeading: "Create your landlord account",
  signupHeading: "Create your Crecy account",
  landlordLead: "Start with the home or space you rent.",
  operatorLead: "Start with the rentals you operate.",
  trial: `New workspaces start with a ${GROWTH_TRIAL_DAYS}-day Growth trial. No card is required.`,
  priceBook: (book: CountryPricing) => book.label,
  annually: " / year",
  monthly: " / month",
  planPreference: "Your plan preference after the trial",
  changePlan: "Change plan",
  invalidLinkDescription: "Request a new sign-in link and try again.",
  useDifferentEmail: "Use a different email",
  changeWorkspace: "Change workspace type",
  checkEmailInstructions: (masked: string | null) =>
    `If a Crecy link is available for ${masked ?? "that address"}, open it to continue. Check your spam folder if it takes a few minutes.`,
  requestFreshLink: "Request a fresh link",
  emailAddress: "Email address",
  signupFailed: "We could not create your account",
  workspaceQuestion: "What would you like to manage?",
  chooseWorkspace: "Choose a workspace",
  ownRentals: "My own rentals",
  managedRentals: "Rentals I manage for owners",
  workEmail: "Work email",
  hidePassword: "Hide password",
  showPassword: "Show password",
  createAccount: "Create account",
  hasAccess: "Already have access?",
  legalIntro: "Review the",
  operatorTerms: "Operator Terms",
  legalConjunction: "and",
  privacyNotice: "Privacy Notice",
  legalPurpose: "before creating a workspace.",
  legalReviewNewTab: "Each document opens in a new tab.",
};

export const AUTH_SIGNUP_COPY: Record<AuthEntryLocale, typeof english> = {
  "en-US": english,
  "es-MX": {
    landlordHeading: "Crea tu cuenta de arrendador",
    signupHeading: "Crea tu cuenta de Crecy",
    landlordLead: "Empieza con la vivienda o el espacio que rentas.",
    operatorLead: "Empieza con las propiedades que administras.",
    trial: `Los espacios de trabajo nuevos incluyen una prueba de Growth por ${GROWTH_TRIAL_DAYS} días. No necesitas tarjeta.`,
    priceBook: (book) => spanishPriceBooks[book.code],
    annually: " / año",
    monthly: " / mes",
    planPreference: "Tu plan preferido para después de la prueba",
    changePlan: "Cambiar de plan",
    invalidLinkDescription: "Solicita un nuevo enlace de acceso e inténtalo de nuevo.",
    useDifferentEmail: "Usar otro correo electrónico",
    changeWorkspace: "Cambiar el tipo de espacio de trabajo",
    checkEmailInstructions: (masked) =>
      `Si hay un enlace de Crecy para ${masked ?? "esa dirección"}, ábrelo para continuar. Si tarda unos minutos, revisa la carpeta de correo no deseado.`,
    requestFreshLink: "Solicitar un nuevo enlace",
    emailAddress: "Dirección de correo electrónico",
    signupFailed: "No pudimos crear tu cuenta",
    workspaceQuestion: "¿Qué te gustaría administrar?",
    chooseWorkspace: "Elige un espacio de trabajo",
    ownRentals: "Mis propias propiedades en renta",
    managedRentals: "Propiedades que administro para sus dueños",
    workEmail: "Correo de trabajo",
    hidePassword: "Ocultar contraseña",
    showPassword: "Mostrar contraseña",
    createAccount: "Crear cuenta",
    hasAccess: "¿Ya tienes acceso?",
    legalIntro: "Consulta los",
    operatorTerms: "Términos para operadores (en inglés)",
    legalConjunction: "y el",
    privacyNotice: "Aviso de privacidad (en inglés)",
    legalPurpose: "antes de crear un espacio de trabajo.",
    legalReviewNewTab: "Cada documento se abre en una pestaña nueva.",
  },
};

const signupFeedbackEs: Record<string, string> = {
  [AUTH_ENTRY_COPY["en-US"].invalidEmail]: AUTH_ENTRY_COPY["es-MX"].invalidEmail,
  [AUTH_ENTRY_COPY["en-US"].passwordLength]: AUTH_ENTRY_COPY["es-MX"].passwordLength,
  [AUTH_ENTRY_COPY["en-US"].checkFields]: AUTH_ENTRY_COPY["es-MX"].checkFields,
  "Unable to start account setup right now. Please try again.": "Por ahora no podemos iniciar la configuración de tu cuenta. Inténtalo de nuevo.",
  "Too many signup attempts. Wait a few minutes and try again.": "Hubo demasiados intentos de registro. Espera unos minutos e inténtalo de nuevo.",
};

export function signupFeedback(locale: AuthEntryLocale, message: string) {
  if (locale === "en-US") return message;
  if (message.startsWith("Invalid option:")) return AUTH_SIGNUP_COPY[locale].chooseWorkspace;
  return Object.hasOwn(signupFeedbackEs, message) ? signupFeedbackEs[message] : message;
}
