import { NextResponse } from "next/server";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { mixedHomeInventoryCode, mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";
import { activateExistingLeaseSchema, readExistingLeaseActivationReceipt } from "@/lib/validation/leasing";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

const unconfirmed = () => errorResponse("The activation could not be confirmed. Confirm the same request before making changes.", 502);

function activationRejection(error: { message: string; code?: string }) {
  const message = error.message;
  if (message === mixedHomeInventoryCode) return errorResponse(mixedHomeInventoryCopy["en-US"], 422);
  if (message === "WORKSPACE_NEW_WORK_UNAVAILABLE") return errorResponse("This workspace has stopped accepting new tenancies.", 409);
  if (message.includes("PROPERTY_SCOPE_DENIED") || message.includes("FINANCE_PERMISSION_REQUIRED")) return errorResponse("You do not have permission for this property or opening balance.", 403);
  if (message.includes("TENANCY_HANDBACK_OVERLAP")) return errorResponse("These dates overlap the previous household’s recorded possession. Choose a start after its handback date.", 409);
  if (/TENANCY_OVERLAP|tenancies_unit_reservation_dates_excl/.test(message)) return errorResponse("This unit already has an overlapping active or scheduled tenancy.", 409);
  if (/TENANCY_POSSESSION_ACTIVE|tenancies_unit_one_physical_possession/.test(message)) return errorResponse("Another household still holds possession of this unit.", 409);
  if (message.includes("IDEMPOTENCY_CONFLICT")) return errorResponse("This retry no longer matches the original activation request.", 409);
  if (message.includes("AGREEMENT_HOUSEHOLD_MISMATCH")) return errorResponse("Responsible renters must match the verified email addresses that signed the filed agreement.", 409);
  if (message.includes("AGREEMENT_SIGNING_ADDRESS_CHANGED")) return errorResponse("A renter’s verified email has changed since signing. Issue a new signing request before activation.", 409);
  if (/AGREEMENT_TENANCY_SCOPE_MISMATCH|AGREEMENT_TENANCY_ALREADY_BOUND/.test(message)) return errorResponse("This filed agreement is unavailable for the selected tenancy. Check the exact scanned PDF and rental.", 409);
  if (message.includes("SIGNED_DOCUMENT_VERSION_CHANGED")) return errorResponse("A newer signed lease PDF was added. Refresh and review its scanned version before activating.", 409);
  if (message.includes("SIGNED_DOCUMENT_NOT_READY")) return errorResponse("Choose the exact active, scanned-clean signed lease PDF for this property and unit.", 422);
  if (message === "COMMAND_IN_PROGRESS") return unconfirmed();
  if (error.code === "40001") return errorResponse("The lease changed during activation. Refresh and review the signed PDF before retrying.", 409);
  if (message.includes("CURRENCY_MISMATCH")) return errorResponse("Lease currency must match the property accounting book.", 422);
  if (error.code === "P0002" || /^(22|23)[0-9A-Z]{3}$/.test(error.code ?? "")) {
    return errorResponse("The tenancy could not be activated. No lease or financial rows were committed.", 422);
  }
  return unconfirmed();
}

export async function POST(request: Request) {
  const parsed = activateExistingLeaseSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the lease and household details.", 400);

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("Sign in to activate a tenancy.", 401);
  if (parsed.data.expectedActorId && parsed.data.expectedActorId !== auth.user.id) {
    return errorResponse("The signed-in account changed. Sign in with the original account to confirm this activation.", 409);
  }
  const organizationId = await getActiveOrganizationId();
  if (organizationId !== parsed.data.organizationId) {
    return errorResponse("The active workspace changed. Reopen lease recording in the intended workspace.", 409);
  }

  try {
    const { data, error } = await supabase.rpc("activate_existing_lease", {
      p_organization_id: organizationId,
      p_property_id: parsed.data.propertyId,
      p_unit_id: parsed.data.unitId,
      p_household: parsed.data.household,
      p_lease: parsed.data.lease,
      p_opening_balance_minor: parsed.data.openingBalanceMinor ?? 0,
      p_first_charge_due_date: parsed.data.firstChargeDueDate ?? null,
      p_idempotency_key: request.headers.get("idempotency-key") ?? crypto.randomUUID(),
    });
    if (error) return activationRejection(error);
    const receipt = readExistingLeaseActivationReceipt(data, parsed.data.lease.signedDocumentVersionId);
    return receipt ? NextResponse.json(receipt, { status: 201 }) : unconfirmed();
  } catch {
    return unconfirmed();
  }
}
