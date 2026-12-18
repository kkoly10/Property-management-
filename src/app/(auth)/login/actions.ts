"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/actions/state";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryLocale, onboardingEntryPath } from "@/lib/auth/entry-locale";
import { isPlausibleTokenHash } from "@/lib/auth/invitation-link";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { AUTH_SURFACE_COPY, authSurfaceFor } from "@/lib/auth/surface-copy";
import { renderAuthEmail } from "@/lib/notifications/auth-email";
import { renderEmailHtml } from "@/lib/notifications/html-email";
import { keepWorkspaceChoiceOnlyForSameAccount, signedInUserBefore } from "@/lib/organization/account-switch";
import { sendViaResend } from "@/lib/notifications/resend";
import { senderFor } from "@/lib/notifications/sender";
import { classifyHost } from "@/lib/runtime/host";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { authEntrySchemas } from "@/lib/validation/auth";
import { UNCONFIRMED_EMAIL_COPY } from "./unconfirmed-email-copy";

/**
 * Where to land someone who signed in without a `next`.
 *
 * Derived from the host the request actually arrived on, because "/app" is the operator workspace and
 * a resident signing in at crecyliving.com was being sent straight into it. The host chooses a
 * default landing path and nothing more — what they can then see is still their relationship and RLS.
 */
async function defaultLandingPath(): Promise<string> {
  return AUTH_SURFACE_COPY[authSurfaceFor(classifyHost((await headers()).get("host")))].homePath;
}

function rateKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** `unconfirmedEmail` lets the form offer the email-link path instead of a password reset. */
export type LoginActionState = ActionState & { unconfirmedEmail?: boolean };

export async function loginAction(_previousState: LoginActionState, formData: FormData): Promise<LoginActionState> {
  const locale = authEntryLocale(formData.get("lang"));
  const copy = AUTH_ENTRY_COPY[locale];
  const result = authEntrySchemas[locale].loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") || undefined,
  });

  if (!result.success) {
    return { status: "error", message: copy.checkFields, fieldErrors: result.error.flatten().fieldErrors };
  }

  try {
    const supabase = await createClient();
    const before = await signedInUserBefore(supabase);
    const { data, error } = await supabase.auth.signInWithPassword({ email: result.data.email, password: result.data.password });

    if (error) {
      // Supabase checks the password before it reports an unconfirmed address, so this branch only
      // ever reaches someone who already typed the right password; it is not an account oracle.
      if (error.code === "email_not_confirmed") {
        return { status: "error", message: UNCONFIRMED_EMAIL_COPY[locale].message, unconfirmedEmail: true };
      }
      return { status: "error", message: copy.incorrectCredentials };
    }
    await keepWorkspaceChoiceOnlyForSameAccount(before, data?.user?.id);
  } catch (error) {
    console.error("Password sign-in failed", error);
    return { status: "error", message: copy.unableToSignIn };
  }

  const next = safeRedirectPath(result.data.next, await defaultLandingPath());
  redirect(onboardingEntryPath(next, locale) ?? next);
}

/**
 * Email a one-time sign-in link.
 *
 * This intentionally uses Supabase's admin generateLink + Crecy/Resend instead of signInWithOtp.
 * signInWithOtp sends Supabase's own PKCE email, whose callback needs the verifier cookie from the
 * browser that REQUESTED the link. Opening that email from iOS Mail in another browser context loses
 * the verifier and /auth/callback cannot exchange the code.
 *
 * generateLink returns the one-time token hash without sending. Crecy emails a link to /auth/confirm,
 * which redeems the hash directly with verifyOtp and therefore works even when the message is opened
 * in a different browser context.
 *
 * The browser response remains identical for an existing account, an unknown address, a throttled
 * request, or a provider failure so this form cannot be used as an account-enumeration oracle.
 */
export async function requestSignInLinkAction(_previousState: ActionState, formData: FormData): Promise<ActionState> {
  const locale = authEntryLocale(formData.get("lang"));
  const copy = AUTH_ENTRY_COPY[locale];
  const result = authEntrySchemas[locale].signInLinkSchema.safeParse({
    email: formData.get("email"),
    next: formData.get("next") || undefined,
  });

  if (!result.success) {
    return { status: "error", message: copy.checkFields, fieldErrors: result.error.flatten().fieldErrors };
  }

  const sent: ActionState = {
    status: "success",
    message: copy.signInLinkNeutral,
  };

  try {
    const headerList = await headers();
    const rawHost = headerList.get("x-forwarded-host") ?? headerList.get("host");
    if (!rawHost) return sent;

    const classification = classifyHost(rawHost);
    if (classification.kind === "unknown" || classification.kind === "marketing" || classification.kind === "vendor") {
      return sent;
    }

    const surface = authSurfaceFor(classification);
    const next = safeRedirectPath(result.data.next, AUTH_SURFACE_COPY[surface].homePath);

    const forwarded = headerList.get("x-forwarded-for")?.split(",")[0]?.trim()
      || headerList.get("x-real-ip")?.trim()
      || "";
    const admin = createAdminClient();
    const { data: throttle, error: throttleError } = await admin.rpc("claim_public_signin_link_attempt", {
      p_email_hash: rateKey(`email:${result.data.email.trim().toLowerCase()}`),
      p_ip_hash: forwarded ? rateKey(`ip:${forwarded}`) : null,
    });
    if (throttleError || (throttle as { allowed?: unknown } | null)?.allowed !== true) return sent;

    const { data, error } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: result.data.email,
    });
    const tokenHash = data?.properties?.hashed_token;
    const userId = data?.user?.id;
    if (error || !userId || !isPlausibleTokenHash(tokenHash)) return sent;

    const protoHeader = headerList.get("x-forwarded-proto");
    const proto = protoHeader === "http" || protoHeader === "https" ? protoHeader : "https";
    const origin = `${proto}://${rawHost}`;
    let confirmUrl: URL;
    try {
      confirmUrl = new URL("/auth/confirm", origin);
    } catch {
      return sent;
    }
    confirmUrl.searchParams.set("token_hash", tokenHash);
    confirmUrl.searchParams.set("type", "magiclink");
    confirmUrl.searchParams.set("next", onboardingEntryPath(next, "en-US") ?? next);
    if (locale === "es-MX") confirmUrl.searchParams.set("lang", locale);

    const rendered = renderAuthEmail({
      actionType: "magiclink",
      language: locale === "es-MX" ? "es" : "en",
      confirmUrl: confirmUrl.toString(),
    });
    const sender = senderFor("auth_email", surface);
    const message = {
      from: sender.from,
      to: result.data.email,
      subject: rendered.subject,
      text: rendered.body,
      html: renderEmailHtml({
        subject: rendered.subject,
        body: rendered.body,
        audience: sender.audience,
        language: rendered.language,
        preheader: rendered.preheader,
        paragraphs: rendered.paragraphs,
        heading: rendered.heading,
        ctaLabel: rendered.ctaLabel,
        ctaUrl: rendered.ctaUrl,
        details: rendered.details,
        securityNote: rendered.securityNote,
        unsubscribeUrl: null,
      }),
      replyTo: sender.replyTo,
      tags: [
        { name: "auth_action", value: "magiclink" },
        { name: "audience", value: sender.audience },
      ],
      // A fresh request must receive its fresh token, so do not key only on user id. Keep the random
      // request identity stable across the one provider retry below.
      idempotencyKey: `signin-link-${userId}-${crypto.randomUUID()}`,
    };

    const delivered = await sendViaResend(message);
    if (!delivered.ok && delivered.retryable) {
      await sendViaResend(message);
    }
    // Deliberately ignore the final result in the browser response. Returning "failed" only for known
    // accounts would reveal account existence.
  } catch {
    return sent;
  }

  return sent;
}
