import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { hasStripeConnectConfiguration, retrieveStandardAccountSnapshot } from "@/lib/stripe/connect";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { stripeConnectionRefreshSchema } from "@/lib/validation/payment-connections";

const errorResponse = (code: string, message: string, status: number) => NextResponse.json({ code, error: message }, { status });

const contextSchema = z.object({
  providerConnectionId: z.uuid(),
  providerAccountId: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  revision: z.string().regex(/^\d+$/),
});

function databaseError(code?: string) {
  if (code === "42501") return errorResponse("FORBIDDEN", "Organization administrator access is required.", 403);
  if (code === "P0002") return errorResponse("NOT_FOUND", "This Stripe connection is unavailable.", 404);
  if (code === "40001") return errorResponse("CONNECTION_CHANGED", "This connection changed while refreshing. Try again.", 409);
  return errorResponse("SERVICE_UNAVAILABLE", "Stripe status could not be refreshed. Try again.", 503);
}

export async function POST(request: Request) {
  const parsed = stripeConnectionRefreshSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("INVALID_REQUEST", "Check the organization and operating entity.", 400);
  const { organizationId, operatingEntityId, expectedActorId } = parsed.data;

  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return errorResponse("AUTHENTICATION_REQUIRED", "Sign in to refresh Stripe status.", 401);
  if (expectedActorId && auth.user.id !== expectedActorId) {
    return errorResponse("PAYMENT_SETUP_CHANGED", "The signed-in account changed. Reopen payment setup.", 409);
  }

  const { data: assurance, error: assuranceError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assuranceError || assurance?.currentLevel !== "aal2") {
    return errorResponse("MFA_REQUIRED", "Verify your authenticator code before refreshing Stripe status.", 403);
  }
  if (organizationId !== await getActiveOrganizationId()) {
    return expectedActorId ? errorResponse("PAYMENT_SETUP_CHANGED", "The selected workspace changed. Reopen payment setup.", 409) : databaseError("42501");
  }
  if (expectedActorId && !hasStripeConnectConfiguration()) {
    return errorResponse("SERVICE_UNAVAILABLE", "Stripe is not configured for this environment.", 503);
  }

  const scope = await supabase.rpc("get_stripe_connection_refresh_context", {
    p_organization_id: organizationId,
    p_operating_entity_id: operatingEntityId,
  });
  if (scope.error) return databaseError(scope.error.code);
  const context = contextSchema.safeParse(scope.data);
  if (!context.success) return databaseError();

  try {
    const snapshot = await retrieveStandardAccountSnapshot(context.data.providerAccountId);
    const result = await createAdminClient().rpc("record_stripe_connection_refresh", {
      p_actor_user_id: auth.user.id,
      p_actor_aal: assurance.currentLevel,
      p_organization_id: organizationId,
      p_operating_entity_id: operatingEntityId,
      p_provider_connection_id: context.data.providerConnectionId,
      p_provider_account_id: snapshot.providerAccountId,
      p_expected_revision: context.data.revision,
      p_capabilities: snapshot.capabilities,
      p_requirements: snapshot.requirements,
      p_charges_enabled: snapshot.chargesEnabled,
      p_payouts_enabled: snapshot.payoutsEnabled,
    });
    if (result.error || !result.data) return databaseError(result.error?.code);
    return NextResponse.json(result.data);
  } catch {
    return databaseError();
  }
}
