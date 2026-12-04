"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { signupSchema } from "@/lib/validation/auth";
import type { ActionState } from "@/lib/actions/state";
import { createAdminClient } from "@/lib/supabase/admin";
import { isPlausibleTokenHash } from "@/lib/auth/invitation-link";
import { sendAuthLink } from "@/lib/auth/send-auth-link";
import { pricingIntentFrom, signupPath, type CustomerPath, type PricingIntent } from "@/lib/marketing/acquisition";

function onboardingDestination(customerPath: "property_manager" | "self_managing", existingAccount = false) {
  if (customerPath === "self_managing") return "/onboarding/landlord";
  return existingAccount ? "/app" : "/onboarding/organization";
}

async function signupDestination(
  admin: ReturnType<typeof createAdminClient>,
  actorId: string,
  customerPath: CustomerPath,
  pricing: PricingIntent | null,
  existingAccount = false,
) {
  const destination = onboardingDestination(customerPath, existingAccount);
  if (!pricing) return destination;

  try {
    const { data, error } = await admin.rpc("create_signup_pricing_intent", {
      p_actor_user_id: actorId,
      p_customer_path: customerPath,
      p_plan: pricing.plan,
      p_price_book: pricing.country,
      p_billing_period: pricing.period,
    });
    if (!error && typeof data === "string") return `${destination}?intent=${encodeURIComponent(data)}`;
  } catch {
    // Account confirmation remains available when a pricing preference cannot be saved.
  }
  return destination;
}

function authErrorCode(error: unknown): string {
  if (!error || typeof error !== "object" || !("code" in error)) return "";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

function authErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object" || !("message" in error)) return "";
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}

/**
 * Supabase intentionally avoids confirming whether an email already owns an account.
 *
 * The admin generate-link endpoint is not the public signUp endpoint, so it may return an explicit
 * existing-user error instead of the public endpoint's obfuscated success. We deliberately collapse
 * those cases back into the same browser response so this form never becomes an account-enumeration
 * oracle.
 */
function isExistingAccountError(error: unknown): boolean {
  const code = authErrorCode(error);
  if (code === "email_exists" || code === "user_already_exists") return true;
  return /already (?:been )?(?:registered|exists)|user.*already/i.test(authErrorMessage(error));
}

function signupFailure(message: string): ActionState {
  return { status: "error", message, requestId: crypto.randomUUID() };
}

function rateKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function claimSignupAttempt(
  admin: ReturnType<typeof createAdminClient>,
  email: string,
): Promise<"allowed" | "limited" | "unavailable"> {
  const requestHeaders = await headers();
  const forwarded = requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim()
    || requestHeaders.get("x-real-ip")?.trim()
    || "";
  const { data, error } = await admin.rpc("claim_public_signup_attempt", {
    p_email_hash: rateKey(`email:${email.trim().toLowerCase()}`),
    p_ip_hash: forwarded ? rateKey(`ip:${forwarded}`) : null,
  });
  if (error) return "unavailable";
  return (data as { allowed?: unknown } | null)?.allowed === true ? "allowed" : "limited";
}

export async function signupAction(_previousState: ActionState, formData: FormData): Promise<ActionState> {
  const pricing = pricingIntentFrom(formData.get("plan"), formData.get("country"), formData.get("period"));
  const result = signupSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    customerPath: formData.get("customerPath") ?? undefined,
  });

  if (!result.success) {
    return { status: "error", message: "Check the highlighted fields.", fieldErrors: result.error.flatten().fieldErrors };
  }

  try {
    const admin = createAdminClient();
    const throttle = await claimSignupAttempt(admin, result.data.email);
    if (throttle === "unavailable") {
      return signupFailure("Unable to start account setup right now. Please try again.");
    }
    if (throttle === "limited") {
      return signupFailure("Too many signup attempts. Wait a few minutes and try again.");
    }

    // Supabase documents generateLink(type="signup") as the custom-email signup flow: it creates the
    // unconfirmed password account and returns the credential without invoking Supabase's restricted
    // built-in mailer.
    const { data, error } = await admin.auth.admin.generateLink({
      type: "signup",
      email: result.data.email,
      password: result.data.password,
    });

    if (error && isExistingAccountError(error)) {
      // An existing customer who lands on Sign up should not be left staring at a promise of an email
      // that will never arrive. Mint a one-time sign-in credential and send it through the SAME Crecy
      // provider. The browser still receives the same neutral completion state as a brand-new signup.
      const signIn = await admin.auth.admin.generateLink({ type: "magiclink", email: result.data.email });
      const tokenHash = signIn.data?.properties?.hashed_token;
      const userId = signIn.data?.user?.id;
      if (!signIn.error && isPlausibleTokenHash(tokenHash) && userId) {
        // Preserve the acquisition intent without creating or selecting an organization implicitly.
        // Professional signups return to /app; a self-managing signup lands on the landlord resolver,
        // which either enters an explicitly selected rental workspace or offers workspace creation.
        await sendAuthLink({
          email: result.data.email,
          actionType: "magiclink",
          tokenHash,
          next: await signupDestination(admin, userId, result.data.customerPath, pricing, true),
          audience: "operator",
        });
      }
      // Fail closed on account enumeration: even if the recovery link could not be minted or sent, the
      // browser gets the same neutral completion state as a new signup.
    } else if (!error) {
      const tokenHash = data?.properties?.hashed_token;
      if (isPlausibleTokenHash(tokenHash) && data?.user?.id) {
        await sendAuthLink({
          email: result.data.email,
          actionType: "signup",
          tokenHash,
          next: await signupDestination(admin, data.user.id, result.data.customerPath, pricing),
          audience: "operator",
        });
      }
    }
  } catch {
    // A lost acknowledgement can still mean mail was accepted. Keep pending identities so a received
    // link can work and a later request can recover. Keep the result neutral for every email address.
  }

  const visiblePath = pricing || result.data.customerPath === "self_managing" ? result.data.customerPath : null;
  redirect(signupPath(visiblePath, pricing, true));
}
