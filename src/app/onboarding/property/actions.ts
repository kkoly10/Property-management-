"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/actions/state";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { createClient } from "@/lib/supabase/server";
import { propertySchema } from "@/lib/validation/portfolio";
import { inventorySetupContextSchema, propertyDraftSchema } from "@/lib/validation/inventory-setup";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { z } from "zod";
import { PROPERTY_SETUP_COPY } from "./property-setup-copy";

type PropertySetupState = ActionState & { revision?: number };

function propertySetupError(copy: (typeof PROPERTY_SETUP_COPY)[AuthEntryLocale]["feedback"], code?: string) {
  if (code === "INVENTORY_SETUP_CHANGED") return copy.draftChanged;
  if (code === "INVENTORY_SETUP_BOOK_UNAVAILABLE") return copy.bookUnavailable;
  if (code === "PLAN_UNAVAILABLE") return copy.planUnavailable;
  if (code === "CURRENCY_MISMATCH") return copy.currencyMismatch;
  if (code === "IDEMPOTENCY_CONFLICT") return copy.operationConflict;
  return copy.unavailable;
}

const spanishFieldErrors: Record<string, string> = {
  accountingBookId: "Elige un libro contable.",
  name: "Escribe el nombre de la propiedad con un máximo de 160 caracteres.",
  propertyType: "Elige el tipo de propiedad.",
  addressLine1: "Escribe la calle y el número con un máximo de 200 caracteres.",
  addressLine2: "Usa un máximo de 200 caracteres para los datos adicionales de la dirección.",
  locality: "Usa un máximo de 120 caracteres para la ciudad o localidad.",
  subdivisionCode: "Usa un máximo de 20 caracteres para el estado o provincia.",
  postalCode: "Usa un máximo de 20 caracteres para el código postal.",
  countryCode: "El país debe corresponder al libro contable.",
  timeZone: "Elige una zona horaria disponible.",
};

export async function createPropertyAction(previous: PropertySetupState, formData: FormData): Promise<PropertySetupState> {
  const fields = Object.fromEntries(formData);
  const locale = authEntryLocale(fields.lang);
  const copy = PROPERTY_SETUP_COPY[locale].feedback;
  const context = inventorySetupContextSchema.safeParse(fields);
  const revision = previous.revision;
  if (!context.success) return { status: "error", revision, message: copy.invalidContext };

  const saving = fields.saveDraft === "yes";
  const draft = saving ? propertyDraftSchema.safeParse(fields) : null;
  const create = saving ? null : propertySchema.safeParse(fields);
  const validation = draft?.error ?? create?.error;
  if (validation) {
    const errors = validation.flatten().fieldErrors;
    const fieldErrors = locale === "es-MX"
      ? Object.fromEntries(Object.keys(errors).map((field) => [field, [spanishFieldErrors[field] ?? copy.checkFields]]))
      : errors;
    return { status: "error", revision, message: copy.checkFields, fieldErrors };
  }

  let propertyId: string;
  try {
    const activeOrganizationId = await getActiveOrganizationId();
    if (activeOrganizationId !== context.data.organizationId) {
      return { status: "error", revision, message: copy.workspaceChanged };
    }
    const supabase = await createClient();
    const binding = {
      p_organization_id: context.data.organizationId,
      p_kind: "property",
      p_expected_revision: context.data.revision,
      p_operation_key: context.data.idempotencyKey,
    };
    if (draft?.success) {
      const { data, error } = await supabase.rpc("save_inventory_setup_draft", { ...binding, p_fields: draft.data });
      const saved = z.object({ revision: z.number().int().positive() }).safeParse(data);
      return !error && saved.success
        ? { status: "success", revision: saved.data.revision, message: copy.draftSaved }
        : { status: "error", revision, message: propertySetupError(copy, error?.message) };
    }
    if (!create?.success) return { status: "error", revision, message: copy.checkProperty };
    const details = propertyDraftSchema.parse(create.data);
    const { data, error } = await supabase.rpc("complete_inventory_setup", {
      ...binding, p_details: details, p_first_action: null,
    });
    const receipt = z.object({ propertyId: z.uuid() }).safeParse(data);
    if (error || !receipt.success) return { status: "error", revision, message: propertySetupError(copy, error?.message) };
    propertyId = receipt.data.propertyId;
  } catch {
    return { status: "error", revision, message: copy.unavailable };
  }
  const next = new URLSearchParams({ fromSetup: "1" });
  if (locale === "es-MX") next.set("lang", locale);
  redirect(`/app/properties/${propertyId}?${next}`);
}
