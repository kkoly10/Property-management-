"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/actions/state";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { setActiveOrganization } from "@/lib/organization/actions";
import { WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { portalHref } from "@/lib/portal-href";

export async function selectRentalWorkspaceAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const locale = authEntryLocale(formData.get("lang"));
  const unavailable: ActionState = { status: "error", message: WORKSPACE_SETUP_COPY[locale].rentalChoiceUnavailable };
  const choices = formData.getAll("organizationId");
  const organizationId = choices[0];
  if (choices.length !== 1 || typeof organizationId !== "string" || !organizationId.trim()) return unavailable;
  if (!await setActiveOrganization(organizationId, "self_managing")) return unavailable;
  redirect(portalHref("/app/rentals", locale));
}
