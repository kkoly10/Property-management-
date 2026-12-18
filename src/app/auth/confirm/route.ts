import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { keepWorkspaceChoiceOnlyForSameAccount, signedInUserBefore } from "@/lib/organization/account-switch";
import { isPlausibleTokenHash } from "@/lib/auth/invitation-link";
import { authEntryPath, authEntryQueryLocale, isDirectSignupRetryPath, onboardingEntryPath, recoverySetupPath } from "@/lib/auth/entry-locale";
import { isPasswordRecoveryProof, passwordRecoveryCookieOptions, PASSWORD_RECOVERY_COOKIES, PASSWORD_RECOVERY_TTL_SECONDS } from "@/lib/auth/password-recovery";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { relationshipInvitationPath } from "@/lib/auth/relationship-invitation-path";
import { staffInvitationPath } from "@/lib/auth/staff-invitation-path";
import { classifyHost } from "@/lib/runtime/host";
import { signupResumeFrom } from "@/lib/marketing/acquisition";

/**
 * Token-hash confirmation for Crecy-rendered authentication email.
 *
 * ── Why this exists next to /auth/callback rather than replacing it ──────────────────────────────
 *
 * `/auth/callback` handles the PKCE `?code=` exchange for flows Supabase itself redirects through.
 * Those exchanges require the originating browser's verifier cookie.
 *
 * Crecy-rendered access mail — invitations, login magic links, signup confirmation and the future Send
 * Email Auth Hook — carries a `token_hash` instead. It points at this route, which redeems the hash
 * directly with `verifyOtp`, so the email can be opened safely in a different browser context. Both
 * routes remain because they redeem different credential types.
 *
 * ── The rules, each of which is a real failure mode ──────────────────────────────────────────────
 *
 *   * `type` is checked against the closed `EmailOtpType` set. An unvalidated value is passed
 *     straight into the auth client.
 *   * `token_hash` is shape-checked and bounded before it is used, so a hostile querystring is
 *     rejected here rather than forwarded upstream.
 *   * `next` goes through `safeRedirectPath`, which accepts only a single-slash relative path.
 *     `new URL(next, request.url)` does NOT constrain the result to this origin, so without it this
 *     would be an open redirect on the authentication path — landing a user who has just signed in on
 *     a site an attacker controls, at the exact moment they are most likely to trust what they see.
 *   * The final redirect is built from the SAFE PATH ALONE, never from the incoming URL. That is what
 *     keeps `token_hash` out of the address bar, out of the next page's referrer, and out of any
 *     analytics or server log that records a destination.
 *   * Nothing here logs the token, and no error message echoes it.
 */

/** The values `verifyOtp` accepts for an email link. Anything else is not forwarded. */
const EMAIL_OTP_TYPES = ["signup", "invite", "magiclink", "recovery", "email_change", "email"] as const;
type EmailOtpType = (typeof EMAIL_OTP_TYPES)[number];

function isEmailOtpType(value: string | null): value is EmailOtpType {
  return typeof value === "string" && (EMAIL_OTP_TYPES as readonly string[]).includes(value);
}

/**
 * Supabase's token hashes are URL-safe text of modest length. Checking the SHAPE before redeeming
 * keeps an oversized or structured value from ever reaching the auth client.
 */
function privateRedirect(destination: URL) {
  return NextResponse.redirect(destination, {
    headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
  });
}

const loopbackHostname = /^(?:localhost|127\.0\.0\.1|\[::1\])$/i;
const loopbackAuthority = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/i;

function confirmationOrigin(request: NextRequest): string {
  const resolved = request.nextUrl;
  const requestHost = request.headers.get("host");
  if (!loopbackHostname.test(resolved.hostname) || !requestHost || !loopbackAuthority.test(requestHost)) return resolved.origin;

  // Next can report localhost internally for a browser request to 127.0.0.1. Both must be
  // loopback on the same port before we preserve the browser's host-only session cookie.
  try {
    const browser = new URL(`${resolved.protocol}//${requestHost}`);
    if (browser.port === resolved.port) return browser.origin;
  } catch {
    // An invalid authority cannot change the existing redirect origin.
  }
  return resolved.origin;
}

/**
 * Where a failed invitation sign-in goes. The emailed one-time sign-in expires after 24 hours (or
 * once used), but the invitation behind it lasts longer, so a failure must keep the invitation token
 * instead of dropping the recipient on a bare sign-in page with nothing to accept. Resident and owner
 * invitations reopen their acceptance page, which offers sign-in; staff invitations go to sign-in with
 * the acceptance page as `next`. Every rejection for the same link still lands in one place.
 */
function invitationFailurePath(next: string, origin: string, locale: Parameters<typeof relationshipInvitationPath>[1]): string | null {
  const target = new URL(next, origin);
  const token = target.searchParams.get("token") ?? "";
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(token)) return null;
  if (target.pathname === "/invitations/accept") return `${relationshipInvitationPath(token, locale)}&link_expired=1`;
  if (target.pathname === "/settings/team/accept") return authEntryPath("/login", locale, { auth_error: "1", next: staffInvitationPath(token, locale) });
  return null;
}

export async function GET(request: NextRequest) {
  const search = request.nextUrl.searchParams;
  const tokenHash = search.get("token_hash");
  const type = search.get("type");
  const next = safeRedirectPath(search.get("next"), "/");
  const locale = authEntryQueryLocale(search);
  const operatorEntry = type === "signup" || type === "magiclink";
  const recoveryHost = type === "recovery" ? classifyHost(request.nextUrl.host) : null;
  const recoveryNext = recoveryHost ? recoverySetupPath(search.getAll("next"), recoveryHost.kind) : undefined;
  const origin = confirmationOrigin(request);

  // A failure must not say WHICH check failed: "bad type" and "bad token" are different answers to
  // someone probing the endpoint. One destination for every rejection.
  const failureUrl = new URL(authEntryPath("/login", locale, { auth_error: "1" }), origin);
  const resume = recoveryHost ? recoveryNext : operatorEntry ? onboardingEntryPath(next, "en-US") : signupResumeFrom(next);
  if (resume) failureUrl.searchParams.set("next", resume);
  if (operatorEntry && search.getAll("type").length === 1 && search.getAll("next").length === 1 && isDirectSignupRetryPath(search.get("next"))) {
    const host = classifyHost(request.nextUrl.host).kind;
    if (host === "app" || host === "development") failureUrl.searchParams.set("signup_retry", "1");
  }
  const invitationFailure = invitationFailurePath(next, origin, locale);
  const failure = privateRedirect(invitationFailure ? new URL(invitationFailure, origin) : failureUrl);

  if (!isEmailOtpType(type) || !isPlausibleTokenHash(tokenHash)) return failure;
  if (recoveryHost) {
    const proof = search.get("recovery_proof");
    if (recoveryHost.kind === "unknown" || recoveryHost.kind === "vendor" || recoveryHost.kind === "marketing"
      || !proof || !isPasswordRecoveryProof(tokenHash, proof)) return failure;

    // Mail previews may follow GET links. Stage the capability on this origin and let the user
    // redeem it only when submitting a new password. The flow ID stops a second link silently
    // changing which account an already-open reset form will update.
    const secure = recoveryHost.kind !== "development" || request.nextUrl.protocol === "https:";
    const response = privateRedirect(new URL(authEntryPath("/reset-password", locale, { next: recoveryNext }), origin));
    const cookieName = PASSWORD_RECOVERY_COOKIES[secure ? 0 : 1];
    response.cookies.set(cookieName, `${crypto.randomUUID()}.${tokenHash}.${proof}`, {
      ...passwordRecoveryCookieOptions(cookieName), maxAge: PASSWORD_RECOVERY_TTL_SECONDS,
    });
    return response;
  }

  const supabase = await createClient();
  const before = await signedInUserBefore(supabase);
  const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) return failure;
  await keepWorkspaceChoiceOnlyForSameAccount(before, data?.user?.id);

  // Built from the validated relative path and this request's ORIGIN only. The incoming query string —
  // which still holds the token hash — is deliberately not carried over.
  const destination = operatorEntry ? onboardingEntryPath(next, locale) ?? next : next;
  return privateRedirect(new URL(destination, origin));
}
