"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { organizationDraftSchema, organizationSchema, organizationSetupContextSchema } from "@/lib/validation/onboarding";
import { resolveOrganizationConsent, requiresPublishedLegalDocuments, DeploymentEnvironmentError } from "@/lib/legal/registry";
import { setActiveOrganization } from "@/lib/organization/actions";
import { getSignupPricingIntent } from "@/lib/organization/setup";
import { signupIntentIdFrom } from "@/lib/marketing/acquisition";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import type { ActionState } from "@/lib/actions/state";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { z } from "zod";
import { CLAIMED_ORGANIZATION_COPY, claimedWorkspacePath } from "./claimed-organization-copy";
import { organizationConsentReview, type OrganizationConsentReview } from "./consent-review";

export async function resumeClaimedOrganizationAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const locale = authEntryLocale(formData.get("lang"));
  const unavailable: ActionState = { status: "error", message: CLAIMED_ORGANIZATION_COPY[locale].unavailable };
  const intents = formData.getAll("intent");
  const intentId = intents.length === 1 ? signupIntentIdFrom(intents[0]) : null;
  if (!intentId) return unavailable;

  try {
    const intent = await getSignupPricingIntent(intentId);
    if (!intent?.organizationId || !await setActiveOrganization(intent.organizationId)) return unavailable;
  } catch {
    return unavailable;
  }
  redirect(claimedWorkspacePath(locale));
}

export type OrganizationSetupState = Omit<ActionState, "status"> & {
  status: ActionState["status"] | "consent_changed";
  revision?: number;
  consentReview?: OrganizationConsentReview;
};

const spanishFieldErrors: Record<string, string> = {
  displayName: "Escribe un nombre de hasta 160 caracteres.",
  slug: "Usa hasta 81 caracteres: letras minúsculas, números y guiones.",
  customerPath: "Elige cómo administras las propiedades.",
  headquartersCountryCode: "Elige el país de la oficina principal.",
  defaultLocale: "Elige una configuración regional.",
  defaultTimeZone: "Elige una zona horaria válida.",
  acceptedTerms: "Acepta los documentos legales enlazados para continuar.",
  consentVersion: "Vuelve a cargar la página y revisa la versión vigente de los documentos.",
};

/**
 * Create the operator's organization.
 *
 * This is the AUTHORITATIVE write boundary, not merely the UI path. Two things make it one:
 *
 *   * the actor id is derived here from `auth.getUser()` and passed to a `service_role`-only command.
 *     The browser never supplies an actor and never holds the service-role key;
 *   * the consent binding is re-resolved on the server and must match, exactly, the binding the page
 *     rendered. A submission that cannot name the documents it accepted is refused.
 *
 * Putting the gate only in this function would not have been enough while `create_organization`
 * remained callable from the browser with an arbitrary `p_terms_version` — that hole is closed by the
 * contract release, which removes the browser grant.
 */
export async function createOrganizationAction(previous: OrganizationSetupState, formData: FormData): Promise<OrganizationSetupState> {
  const state = await submitOrganizationSetup(previous, formData);
  return { ...state, revision: state.revision ?? previous.revision };
}

async function submitOrganizationSetup(previous: OrganizationSetupState, formData: FormData): Promise<OrganizationSetupState> {
  const fields = Object.fromEntries(formData);
  const locale = authEntryLocale(fields.lang);
  const spanish = locale === "es-MX";
  const message = (en: string, es: string) => spanish ? es : en;
  const fieldErrors = (errors: Record<string, string[]> | undefined) => {
    if (!errors || !spanish) return errors;
    return Object.fromEntries(Object.keys(errors).map((field) => [field, [spanishFieldErrors[field] ?? "Revisa este dato y vuelve a intentarlo."]]));
  };
  const checkFields = message("Check the highlighted fields.", "Revisa los campos marcados.");
  const changedDraft = message("This setup changed in another tab or device. Reload to see the latest draft.", "La configuración cambió en otra pestaña o dispositivo. Vuelve a cargar la página para ver el borrador más reciente.");
  const draftFailed = message("The draft could not be saved. Reload to check your setup.", "No pudimos guardar el borrador. Vuelve a cargar la página para revisar tu configuración.");
  const createFailed = message("We couldn't create your workspace right now. Please try again in a few minutes.", "No pudimos crear tu espacio de trabajo en este momento. Vuelve a intentarlo en unos minutos.");
  const sessionExpired = message("Your session expired. Sign in and try again.", "Tu sesión venció. Inicia sesión y vuelve a intentarlo.");
  const setup = fields.startPath !== undefined ? organizationSetupContextSchema.safeParse(fields) : null;
  if (setup && !setup.success) {
    return { status: "error", revision: previous.revision, message: message("Reload workspace setup before continuing.", "Vuelve a cargar la página antes de continuar.") };
  }
  if (fields.saveDraft === "yes") {
    const draft = organizationDraftSchema.safeParse(fields);
    if (!setup?.success || !draft.success) {
      return { status: "error", revision: previous.revision, message: checkFields, fieldErrors: fieldErrors(draft.error?.flatten().fieldErrors) };
    }
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc("save_organization_setup_draft", {
        p_start_path: setup.data.startPath,
        p_signup_intent: setup.data.signupIntentId ?? null,
        p_expected_revision: setup.data.setupRevision,
        p_operation_key: setup.data.idempotencyKey,
        p_fields: draft.data,
      });
      const saved = z.object({ revision: z.number().int().positive() }).safeParse(data);
      if (!error && saved.success) {
        return { status: "success", revision: saved.data.revision, message: message("Draft saved. Open this setup on another device to continue.", "Borrador guardado. Puedes abrir esta configuración en otro dispositivo para continuar.") };
      }
      const changed = error?.message === "ORGANIZATION_SETUP_CHANGED";
      return { status: "error", revision: previous.revision, message: changed ? changedDraft : draftFailed };
    } catch {
      return { status: "error", revision: previous.revision, message: draftFailed };
    }
  }
  const result = organizationSchema.safeParse(fields);
  if (!result.success) {
    const errors = result.error.flatten().fieldErrors;
    return { status: "error", revision: previous.revision, message: spanish && errors.consentVersion ? spanishFieldErrors.consentVersion : checkFields, fieldErrors: fieldErrors(errors) };
  }

  // The version sent to the command is DERIVED from the documents the server can actually produce,
  // never from a literal and never from the client. This once sent a hardcoded "2026-07-20" — a date
  // with no corresponding artifact — next to a checkbox that linked to nothing.
  let consent;
  try {
    consent = resolveOrganizationConsent({ requirePublished: requiresPublishedLegalDocuments() });
  } catch (error) {
    // A misconfigured deployment environment must not silently relax the publication gate.
    if (error instanceof DeploymentEnvironmentError) {
      return { status: "error", message: message("This deployment is misconfigured and cannot record consent. Contact Crecy support.", "Este entorno no puede registrar la aceptación. Comunícate con el equipo de soporte de Crecy.") };
    }
    throw error;
  }

  if (!consent.ok) {
    // Fail closed. Recording consent against a document that is not published would be inventing
    // evidence, which is worse than refusing to create the workspace (file 27 §5.A4).
    const detail = consent.missing.join(", ");
    return {
      status: "error",
      message: consent.reason === "LEGAL_DOCUMENT_NOT_PUBLISHED"
        ? message(`Crecy cannot create a workspace until its binding legal documents are published (${detail}). This is a configuration gate, not a problem with your details.`, "Podrás crear el espacio de trabajo cuando Crecy publique los documentos legales obligatorios.")
        : message(`A required legal document is missing from this deployment (${detail}). Contact Crecy support.`, "Falta un documento legal obligatorio en este entorno. Comunícate con el equipo de soporte de Crecy."),
    };
  }

  // EXACT match, not "compare if present". The submitted version is required by the schema, so the
  // only way to reach here with a different one is that the artifacts changed between render and
  // submit — in which case the user has accepted something that is no longer current.
  if (result.data.consentVersion !== consent.binding.version) {
    return {
      status: "consent_changed",
      message: WORKSPACE_SETUP_COPY[locale].legalChanged,
      consentReview: organizationConsentReview(consent.binding),
    };
  }

  let organizationId: string;
  try {
    // The actor is derived server-side from the session. A browser-supplied id would let any
    // signed-in user create an organization owned by someone else.
    const supabase = await createClient();
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) return { status: "error", message: sessionExpired };

    const admin = createAdminClient();
    const command = {
      p_actor_user_id: userData.user.id,
      p_display_name: result.data.displayName,
      p_slug: result.data.slug,
      p_customer_path: result.data.customerPath,
      p_headquarters_country_code: result.data.headquartersCountryCode,
      p_default_locale: result.data.defaultLocale,
      p_default_time_zone: result.data.defaultTimeZone,
      p_terms_version: consent.binding.version,
      p_idempotency_key: result.data.idempotencyKey,
    };
    const { p_idempotency_key, ...setupCommand } = command;
    const { data, error } = setup?.success
      ? await admin.rpc("complete_organization_setup_draft", {
        ...setupCommand,
        p_start_path: setup.data.startPath,
        p_signup_intent: setup.data.signupIntentId ?? null,
        p_expected_revision: setup.data.setupRevision,
        p_operation_key: p_idempotency_key,
      })
      : result.data.signupIntentId
        ? await admin.rpc("create_organization_from_signup_intent", { ...command, p_intent_id: result.data.signupIntentId })
        : await admin.rpc("create_organization_as_actor", command);

    if (error || !data) {
      const code = error?.message ?? "";
      if (code.includes("IDEMPOTENCY_CONFLICT")) return { status: "error", message: message("That request was already used with different details. Reload and try again.", "Esta solicitud ya se usó con otros datos. Vuelve a cargar la página e inténtalo de nuevo.") };
      if (code.includes("COMMAND_IN_PROGRESS")) return { status: "error", message: message("This workspace is already being created.", "Ya se está creando este espacio de trabajo.") };
      if (code.includes("ORGANIZATION_SETUP_CHANGED")) return { status: "error", revision: previous.revision, message: changedDraft };
      if (code.includes("SIGNUP_INTENT_UNAVAILABLE")) return { status: "error", message: message("This setup link expired or belongs to another account. Open the workspace setup page and try again.", "Este enlace venció o corresponde a otra cuenta. Abre la página de configuración e inténtalo de nuevo.") };
      if (code.includes("CONSENT_VERSION_REQUIRED")) return { status: "error", message: message("The accepted Terms and Privacy Notice version is missing. Reload and try again.", spanishFieldErrors.consentVersion) };
      if (code.includes("ACTOR_REQUIRED") || code.includes("ACTOR_NOT_FOUND")) return { status: "error", message: sessionExpired };
      if (code.includes("INVALID_ORGANIZATION_SETUP_DRAFT")) return { status: "error", revision: previous.revision, message: message("Some setup details are missing or no longer valid. Reload the page and check them.", "Faltan datos de la configuración o ya no son válidos. Vuelve a cargar la página y revísalos.") };
      if (code.includes("duplicate key") || code.includes("organizations_slug")) {
        const slugTaken = message("That workspace identifier is already in use.", "Ese identificador del espacio de trabajo ya está en uso.");
        return { status: "error", message: `${slugTaken} ${message("Choose another.", "Elige otro.")}`, fieldErrors: { slug: [slugTaken] } };
      }
      // Never show the raw database code. Keep it in the server log for support instead.
      console.error("Workspace creation failed", { code: error?.code, message: error?.message });
      return { status: "error", message: createFailed };
    }

    organizationId = String((data as { organizationId?: unknown }).organizationId ?? "");
    if (!organizationId) {
      console.error("Workspace creation returned no organization id");
      return { status: "error", message: message("Your workspace may have been created. Open your workspaces to check before trying again.", "Es posible que tu espacio de trabajo ya se haya creado. Abre tus espacios de trabajo para revisarlo antes de volver a intentarlo.") };
    }
  } catch (error) {
    console.error("Workspace creation threw", error);
    return { status: "error", message: createFailed };
  }

  // Make the organization the operator JUST created the active one, using the id the command
  // returned. Inferring it from membership ordering would be exactly the implicit-organization bug
  // A3 removed — and for an operator who already belongs to another organization it would silently
  // continue onboarding inside the WRONG tenant, putting the entity, book and first property there.
  const selected = await setActiveOrganization(organizationId);
  if (selected === false) {
    return { status: "error", message: message("Your workspace was created. Open the workspace selector to continue setup.", "Se creó el espacio de trabajo. Abre el selector de espacios para continuar la configuración.") };
  }

  if (result.data.customerPath === "self_managing") redirect(spanish ? "/app/rentals/new?lang=es-MX" : "/app/rentals/new");
  redirect(spanish ? "/onboarding/entity?lang=es-MX" : "/onboarding/entity");
}
