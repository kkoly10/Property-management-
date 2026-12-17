"use server";

import { redirect } from "next/navigation";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { createClient } from "@/lib/supabase/server";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { entityBookSchema, entityBookDraftSchema } from "@/lib/validation/onboarding";
import type { EntitySetupActionState } from "./setup-state";
import { z } from "zod";
import { ENTITY_SETUP_COPY } from "./entity-setup-copy";

const setupContext = z.object({
  organizationId: z.uuid(),
  revision: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(2147483646)),
});

function setupError(code: string, copy: (typeof ENTITY_SETUP_COPY)[keyof typeof ENTITY_SETUP_COPY]["feedback"]) {
  if (code === "WORKSPACE_SETUP_REVISION_CHANGED") return copy.draftChanged;
  if (code === "WORKSPACE_BOOK_ALREADY_SETUP") return copy.bookAlreadySetup;
  if (code === "IDEMPOTENCY_CONFLICT") return copy.operationConflict;
  if (code === "WORKSPACE_SETUP_UNAVAILABLE") return copy.unavailable;
  return copy.unconfirmed;
}

const spanishFieldErrors: Record<string, string> = {
  legalName: "Escribe el nombre legal con un máximo de 200 caracteres.",
  displayName: "Escribe el nombre para mostrar con un máximo de 160 caracteres.",
  countryCode: "Elige el país en el que opera la entidad.",
  entityType: "Elige el tipo de entidad.",
  currencyCode: "La moneda funcional debe corresponder al país de la entidad.",
  bookName: "Escribe el nombre del libro con un máximo de 120 caracteres.",
};

export async function createEntityBookAction(previous: EntitySetupActionState, formData: FormData): Promise<EntitySetupActionState> {
  const fields = Object.fromEntries(formData);
  const locale = authEntryLocale(fields.lang);
  const copy = ENTITY_SETUP_COPY[locale].feedback;
  const fieldErrors = (errors: Record<string, string[]>) => locale === "es-MX"
    ? Object.fromEntries(Object.keys(errors).map((field) => [field, [spanishFieldErrors[field] ?? copy.checkFields]]))
    : errors;
  const context = setupContext.safeParse(fields);
  const revision = previous.revision;
  if (!context.success) {
    return { status: "error", revision, message: copy.invalidContext };
  }
  const expectedOrganizationId = context.data.organizationId;
  const saving = formData.get("saveDraft") === "yes";
  const draft = saving ? entityBookDraftSchema.safeParse(fields) : null;
  if (draft && !draft.success) {
    return { status: "error", revision, message: copy.checkFields, fieldErrors: fieldErrors(draft.error.flatten().fieldErrors) };
  }
  const create = saving ? null : entityBookSchema.safeParse(fields);
  if (create && !create.success) {
    return { status: "error", revision, message: copy.checkFields, fieldErrors: fieldErrors(create.error.flatten().fieldErrors) };
  }

  try {
    const activeOrganizationId = await getActiveOrganizationId();
    if (activeOrganizationId !== expectedOrganizationId) {
      return { status: "error", revision, message: copy.workspaceChanged };
    }
    const supabase = await createClient();
    if (draft?.success) {
      const { data, error } = await supabase.rpc("save_workspace_book_setup_draft", {
        p_organization_id: expectedOrganizationId,
        p_expected_revision: context.data.revision,
        p_fields: draft.data,
      });
      if (error) return { status: "error", revision, message: setupError(error.message, copy) };
      const saved = z.object({ revision: z.number().int().positive() }).safeParse(data);
      if (!saved.success) return { status: "error", revision, message: copy.confirmDraft };
      return { status: "success", message: copy.draftSaved, revision: saved.data.revision };
    }
    if (!create?.success) return { status: "error", revision, message: copy.checkBook };

    const { error } = await supabase.rpc("complete_workspace_book_setup", {
      p_organization_id: expectedOrganizationId,
      p_expected_revision: context.data.revision,
      p_legal_name: create.data.legalName,
      p_display_name: create.data.displayName,
      p_country_code: create.data.countryCode,
      p_entity_type: create.data.entityType,
      p_currency_code: create.data.currencyCode,
      p_book_name: create.data.bookName,
      p_operation_key: create.data.idempotencyKey,
    });

    if (error) {
      if (setupError(error.message, copy) === copy.unconfirmed) console.error("Entity and book setup failed", { code: error.code, message: error.message });
      return { status: "error", revision, message: setupError(error.message, copy) };
    }
  } catch (error) {
    console.error("Entity and book setup threw", error);
    return { status: "error", revision, message: copy.unexpected };
  }

  redirect(locale === "es-MX" ? "/onboarding/property?lang=es-MX" : "/onboarding/property");
}
