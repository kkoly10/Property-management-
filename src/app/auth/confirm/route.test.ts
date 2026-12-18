import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderNotification } from "@/lib/notifications/templates";
import { passwordRecoveryUrl, readPasswordRecovery, PASSWORD_RECOVERY_COOKIES } from "@/lib/auth/password-recovery";
import { professionalSignupSignInPath } from "@/lib/auth/entry-locale";

/**
 * The token-hash confirmation boundary.
 *
 * This route redeems a credential that arrived in a URL, which makes three things load-bearing: that
 * the redemption is only ever attempted for a value of the right shape and a type from the closed
 * `verifyOtp` set, that the destination afterwards cannot be chosen by whoever built the link, and
 * that the token does not survive into the address bar the recipient is left on.
 *
 * The Supabase client is stubbed, so what is under test is this route's own decision-making rather
 * than GoTrue's.
 */
const verifyOtp = vi.fn(async () => ({ error: null as { message: string } | null }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { verifyOtp } }),
}));

const { GET } = await import("./route");

/** The route reads `request.nextUrl`, which a plain Request does not carry. */
function confirmRequest(query: string, origin = "https://app.crecyos.com", browserHost?: string) {
  const url = `${origin}/auth/confirm${query}`;
  const nextUrl = new URL(url);
  const headers = new Headers({ host: browserHost ?? nextUrl.host });
  return { nextUrl, url, headers } as unknown as Parameters<typeof GET>[0];
}

const GOOD_HASH = "abcdef0123456789abcdef0123456789";

beforeEach(() => {
  verifyOtp.mockReset();
  verifyOtp.mockResolvedValue({ error: null });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("the token-hash confirmation route", () => {
  it("redeems a rendered Spanish resident invitation and keeps only the original acceptance token in the destination", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.crecyos.com");
    vi.stubEnv("NEXT_PUBLIC_LIVING_ROOT_DOMAIN", "crecyliving.com");
    const invitationToken = "abc-DEF_123";
    const rendered = renderNotification({ templateCode: "resident_invitation", locale: "es-MX", payload: {
      invitationToken, authTokenHash: GOOD_HASH,
    } });
    expect(rendered?.ctaLabel).toBe("Abrir mi portal de residente");
    const link = new URL(rendered!.ctaUrl!);
    expect(link.origin).toBe("https://crecyliving.com");
    expect(link.pathname).toBe("/auth/confirm");
    expect(link.searchParams.get("lang")).toBe("es-MX");

    const response = await GET(confirmRequest(link.search, link.origin));
    expect(verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: "magiclink", token_hash: GOOD_HASH });
    expect(response.headers.get("location")).toBe(`${link.origin}/invitations/accept?token=${invitationToken}&lang=es-MX`);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");

    // An expired or used sign-in must not lose the invitation: it reopens the acceptance page.
    verifyOtp.mockResolvedValueOnce({ error: { message: "Expired credential." } });
    const expired = await GET(confirmRequest(link.search, link.origin));
    expect(expired.headers.get("location")).toBe(`${link.origin}/invitations/accept?token=${invitationToken}&lang=es-MX&link_expired=1`);
  });

  it("sends an expired staff invitation sign-in to sign-in with the invitation as next", async () => {
    verifyOtp.mockResolvedValueOnce({ error: { message: "Expired credential." } });
    const query = new URLSearchParams({ type: "magiclink", token_hash: GOOD_HASH, next: "/settings/team/accept?token=staff-TOKEN_1" });
    const response = await GET(confirmRequest(`?${query}`));
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(Object.fromEntries(location.searchParams)).toEqual({ next: "/settings/team/accept?token=staff-TOKEN_1", auth_error: "1" });
  });

  it("does not treat a malformed invitation token as an invitation to keep", async () => {
    const query = new URLSearchParams({ type: "magiclink", token_hash: "bad", next: "/invitations/accept?token=<script>" });
    const response = await GET(confirmRequest(`?${query}`));
    expect(new URL(response.headers.get("location")!).pathname).toBe("/login");
  });

  it("carries Spanish and an exact signup continuation after redeeming the same OTP", async () => {
    const intent = "20000000-0000-4000-8000-000000000001";
    const next = `/onboarding/continue?intent=${intent}&path=property_manager&unrecognized=1`;
    const query = new URLSearchParams({ type: "signup", token_hash: GOOD_HASH, next, lang: "es-MX" });
    const response = await GET(confirmRequest(`?${query}`));
    expect(verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: "signup", token_hash: GOOD_HASH });
    expect(response.headers.get("location")).toBe(`https://app.crecyos.com/onboarding/continue?intent=${intent}&path=property_manager&lang=es-MX`);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("keeps a Spanish landlord destination on neutral link failure", async () => {
    const query = new URLSearchParams({ type: "magiclink", token_hash: "bad", next: "/onboarding/landlord?token_hash=discard", lang: "es-MX" });
    const response = await GET(confirmRequest(`?${query}`));
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(Object.fromEntries(location.searchParams)).toEqual({ next: "/onboarding/landlord", auth_error: "1", lang: "es-MX" });
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it.each([
    ["signup", "/onboarding/landlord"],
    ["magiclink", "/onboarding/organization"],
  ])("offers the existing fresh-link form after an unpriced %s rejection for %s", async (type, next) => {
    const query = new URLSearchParams({ type, token_hash: GOOD_HASH, next, lang: "es-MX" });
    verifyOtp.mockResolvedValueOnce({ error: { message: "The credential expired." } });

    const response = await GET(confirmRequest(`?${query}`));

    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(Object.fromEntries(location.searchParams)).toEqual({ next, auth_error: "1", signup_retry: "1", lang: "es-MX" });
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(verifyOtp).toHaveBeenCalledExactlyOnceWith({ type, token_hash: GOOD_HASH });
  });

  it.each([
    { description: "a recovery request", type: "recovery", targets: ["/onboarding/landlord"], origin: "https://app.crecyos.com" },
    { description: "a different host", type: "signup", targets: ["/onboarding/landlord"], origin: "https://owner.crecyos.com" },
    { description: "ambiguous destinations", type: "signup", targets: ["/onboarding/landlord", "/onboarding/organization"], origin: "https://app.crecyos.com" },
    { description: "an unverified intent", type: "signup", targets: ["/onboarding/organization?intent=discard"], origin: "https://app.crecyos.com" },
  ])("omits the unpriced signup retry marker for $description", async ({ type, targets, origin }) => {
    const query = new URLSearchParams({ type, token_hash: "invalid" });
    for (const next of targets) query.append("next", next);

    const response = await GET(confirmRequest(`?${query}`, origin));

    expect(new URL(response.headers.get("location")!).searchParams.has("signup_retry")).toBe(false);
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("redeems the unpriced professional link on the canonical Spanish continuation", async () => {
    const next = `${professionalSignupSignInPath}&token_hash=discard&plan=pro#discard`;
    const query = new URLSearchParams({ type: "magiclink", token_hash: GOOD_HASH, next, lang: "es-MX" });
    const response = await GET(confirmRequest(`?${query}`));
    expect(verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: "magiclink", token_hash: GOOD_HASH });
    expect(response.headers.get("location")).toBe(`https://app.crecyos.com${professionalSignupSignInPath}&lang=es-MX`);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it.each([
    [`https://outside.invalid${professionalSignupSignInPath}`, "/"],
    [`${professionalSignupSignInPath}&intent=unverified`, "/onboarding/continue?path=property_manager&lang=es-MX"],
    [`${professionalSignupSignInPath}&entry=sign-in`, "/onboarding/continue?path=property_manager&lang=es-MX"],
  ])("keeps a modified professional callback within the existing safe continuation rules", async (next, expected) => {
    const query = new URLSearchParams({ type: "magiclink", token_hash: GOOD_HASH, next, lang: "es-MX" });
    const response = await GET(confirmRequest(`?${query}`));
    expect(response.headers.get("location")).toBe(`https://app.crecyos.com${expected}`);
  });

  it("keeps the unpriced professional destination on neutral link failure", async () => {
    const query = new URLSearchParams({ type: "magiclink", token_hash: "bad", next: professionalSignupSignInPath, lang: "es-MX" });
    const response = await GET(confirmRequest(`?${query}`));
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(Object.fromEntries(location.searchParams)).toEqual({ next: professionalSignupSignInPath, auth_error: "1", lang: "es-MX" });
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it.each(["/onboarding/entity", "/onboarding/property", "/app/rentals/new"])("keeps the exact Spanish draft destination across link redemption and retry for %s", async (path) => {
    const next = `${path}?intent=unverified&org=unverified&lang=en-US`;
    const query = new URLSearchParams({ type: "magiclink", token_hash: "bad", next, lang: "es-MX" });
    const failure = await GET(confirmRequest(`?${query}`));
    const fallback = new URL(failure.headers.get("location")!);
    expect(fallback.pathname).toBe("/login");
    expect(Object.fromEntries(fallback.searchParams)).toEqual({ next: path, auth_error: "1", lang: "es-MX" });
    expect(verifyOtp).not.toHaveBeenCalled();

    query.set("token_hash", GOOD_HASH);
    const success = await GET(confirmRequest(`?${query}`));
    expect(verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: "magiclink", token_hash: GOOD_HASH });
    expect(success.headers.get("location")).toBe(`https://app.crecyos.com${path}?lang=es-MX`);
    expect(success.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("redeems a well-formed link and lands on the requested path", async () => {
    const response = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=magiclink&next=%2Fsettings%2Fteam%2Faccept`));
    expect(verifyOtp).toHaveBeenCalledWith({ type: "magiclink", token_hash: GOOD_HASH });
    expect(response.headers.get("location")).toBe("https://app.crecyos.com/settings/team/accept");
  });

  it("leaves the token behind when it redirects", async () => {
    // The destination URL is what the browser puts in the address bar, sends as a Referer, and hands
    // to any analytics on the next page. Carrying the incoming query string through would publish a
    // live credential to all three.
    const response = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=magiclink&next=%2Fhome`));
    const location = response.headers.get("location") ?? "";
    expect(location).not.toContain(GOOD_HASH);
    expect(location).not.toContain("token_hash");
  });

  it("stages an app-issued recovery link without redeeming it or carrying the URL credential forward", async () => {
    vi.stubEnv("CRECY_PASSWORD_RECOVERY_SECRET", "fixture-only-recovery-proof-secret");
    const link = passwordRecoveryUrl("https://app.crecyos.com", GOOD_HASH);
    link.searchParams.set("next", "//elsewhere.invalid");
    const response = await GET(confirmRequest(link.search));

    expect(verifyOtp).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe("https://app.crecyos.com/reset-password");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const cookie = response.cookies.get(PASSWORD_RECOVERY_COOKIES[0]);
    expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax", path: "/", maxAge: 600 });
    expect(readPasswordRecovery(response.cookies)).toMatchObject({ tokenHash: GOOD_HASH });
  });

  it("rejects a rewritten or token-swapped recovery link before setting a cookie", async () => {
    vi.stubEnv("CRECY_PASSWORD_RECOVERY_SECRET", "fixture-only-recovery-proof-secret");
    const proof = passwordRecoveryUrl("https://app.crecyos.com", GOOD_HASH).searchParams.get("recovery_proof");
    for (const query of [
      `?type=recovery&token_hash=${GOOD_HASH}`,
      `?type=recovery&token_hash=${"c".repeat(48)}&recovery_proof=${proof}`,
    ]) {
      const response = await GET(confirmRequest(query));
      expect(response.headers.get("location")).toContain("/login?auth_error=1");
      expect(response.cookies.getAll()).toEqual([]);
    }
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("keeps the exact Spanish setup target while stripping the staged recovery credential from the reset URL", async () => {
    vi.stubEnv("CRECY_PASSWORD_RECOVERY_SECRET", "fixture-only-recovery-proof-secret");
    const next = "/onboarding/continue?intent=20000000-0000-4000-8000-000000000001&path=property_manager";
    const link = passwordRecoveryUrl("https://app.crecyos.com", GOOD_HASH);
    link.searchParams.set("next", `${next}&lang=en-US&org=discard&token_hash=discard`);
    link.searchParams.set("lang", "es-MX");
    const response = await GET(confirmRequest(link.search));
    const reset = new URL(response.headers.get("location")!);
    expect(reset.pathname).toBe("/reset-password");
    expect(Object.fromEntries(reset.searchParams)).toEqual({ next, lang: "es-MX" });
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(readPasswordRecovery(response.cookies)).toMatchObject({ tokenHash: GOOD_HASH });
    expect(verifyOtp).not.toHaveBeenCalled();

    link.searchParams.delete("recovery_proof");
    const rejected = await GET(confirmRequest(link.search));
    const retry = new URL(rejected.headers.get("location")!);
    expect(retry.pathname).toBe("/login");
    expect(Object.fromEntries(retry.searchParams)).toEqual({ next, lang: "es-MX", auth_error: "1" });
    expect(rejected.cookies.getAll()).toEqual([]);
  });

  it.each([
    ["app.crecyos.com", ["/onboarding/organization", "/onboarding/landlord"]],
    ["app.crecyos.com", ["https://outside.invalid/onboarding/organization"]],
    ["owner.crecyos.com", ["/onboarding/organization"]],
  ])("keeps a valid recovery link generic when the setup return is ambiguous or unsupported on %s", async (host, targets) => {
    vi.stubEnv("CRECY_PASSWORD_RECOVERY_SECRET", "fixture-only-recovery-proof-secret");
    const link = passwordRecoveryUrl(`https://${host}`, GOOD_HASH);
    for (const target of targets) link.searchParams.append("next", target);

    const response = await GET(confirmRequest(link.search, link.origin));
    expect(response.headers.get("location")).toBe(`https://${host}/reset-password`);
    expect(readPasswordRecovery(response.cookies)).toMatchObject({ tokenHash: GOOD_HASH });
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("refuses to leave this origin, however the destination is disguised", async () => {
    // `new URL(next, request.url)` does NOT constrain the result to the base origin, so without
    // `safeRedirectPath` each of these lands a just-signed-in user on someone else's site.
    for (const hostile of ["https://evil.example/x", "//evil.example/x", "/\\evil.example"]) {
      const response = await GET(confirmRequest(
        `?token_hash=${GOOD_HASH}&type=magiclink&next=${encodeURIComponent(hostile)}`,
      ));
      const location = response.headers.get("location") ?? "";
      expect(location, hostile).toContain("https://app.crecyos.com/");
      expect(location, hostile).not.toContain("evil.example");
    }
  });

  it("never forwards a type outside the verifyOtp set", async () => {
    for (const type of ["reauthentication", "phone_change", "", "magiclink; drop"]) {
      const response = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=${encodeURIComponent(type)}`));
      expect(response.headers.get("location"), type).toContain("/login?auth_error=1");
    }
    expect(verifyOtp, "an unvalidated type reached the auth client").not.toHaveBeenCalled();
  });

  it("never forwards a token hash of the wrong shape", async () => {
    for (const hash of ["short", "a".repeat(513), "has spaces in it 0123456789", "../../etc/passwd0000"]) {
      const response = await GET(confirmRequest(`?token_hash=${encodeURIComponent(hash)}&type=magiclink`));
      expect(response.headers.get("location"), hash).toContain("/login?auth_error=1");
    }
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("gives one answer to every rejection, so the endpoint cannot be probed", async () => {
    // A wrong account, an expired link, a superseded link and a forged one are four different reasons.
    // Distinguishing them tells whoever is probing which half of the credential they got right.
    verifyOtp.mockResolvedValue({ error: { message: "Token has expired or is invalid" } });
    const expired = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=magiclink&next=%2Fhome`));

    verifyOtp.mockResolvedValue({ error: { message: "User from sub claim in JWT does not exist" } });
    const wrongAccount = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=magiclink&next=%2Fhome`));

    const badShape = await GET(confirmRequest("?token_hash=nope&type=magiclink&next=%2Fhome"));

    const destinations = [expired, wrongAccount, badShape].map((r) => r.headers.get("location"));
    expect(new Set(destinations).size, "rejections are distinguishable from each other").toBe(1);
    expect(destinations[0]).toContain("/login?auth_error=1");
  });

  it("does not echo the failure reason to the browser", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "Token has expired or is invalid" } });
    const response = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=magiclink`));
    const location = response.headers.get("location") ?? "";
    expect(location).not.toContain("expired");
    expect(location).not.toContain(GOOD_HASH);
  });

  it("keeps signup recovery's opaque destination when the email link expires", async () => {
    const next = "/onboarding/continue?intent=20000000-0000-4000-8000-000000000001&path=property_manager";
    const query = `?token_hash=${GOOD_HASH}&type=signup&next=${encodeURIComponent(next)}`;
    verifyOtp.mockResolvedValue({ error: { message: "Token has expired or is invalid" } });
    const response = await GET(confirmRequest(query));
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("auth_error")).toBe("1");
    expect(location.searchParams.get("next")).toBe(next);
    expect(location.href).not.toContain(GOOD_HASH);
  });

  it("lands a link with no destination on the root rather than nowhere", async () => {
    const response = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=invite`));
    expect(response.headers.get("location")).toBe("https://app.crecyos.com/");
  });

  it("keeps the browser loopback origin when Next internally resolves another loopback alias", async () => {
    const response = await GET(confirmRequest(
      `?token_hash=${GOOD_HASH}&type=magiclink&next=%2Fonboarding%2Flandlord`,
      "http://localhost:3227",
      "127.0.0.1:3227",
    ));
    expect(response.headers.get("location")).toBe("http://127.0.0.1:3227/onboarding/landlord");
  });

  it("does not use an unrelated Host header or a different loopback port as the confirmation origin", async () => {
    const query = `?token_hash=${GOOD_HASH}&type=magiclink&next=%2Fapp`;
    for (const wrongHost of ["example.invalid:3227", "127.0.0.1:3228", "127.0.0.1:3227@elsewhere.invalid"]) {
      const response = await GET(confirmRequest(query, "http://localhost:3227", wrongHost));
      expect(response.headers.get("location")).toBe("http://localhost:3227/app");
    }
  });

  it.each(["en-US", "es-MX", "fr-CA"])("redeems the exact staff invitation link rendered for %s", async (locale) => {
    // The joined proof the review asked for: the URL the worker renders is redeemed by this route and
    // lands on the acceptance path carrying the Crecy invitation token. The link is not hand-written
    // here — it is the one `renderNotification` emits for a staff invitation, so if the template's
    // shape drifts from what this route accepts, this fails.
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.crecyos.com");
    const rendered = renderNotification({
      templateCode: "staff_invitation",
      locale,
      payload: { organizationName: "Northstar", invitationToken: "tok-abc_123", authTokenHash: GOOD_HASH, mfaRequired: true },
    })!;

    const built = new URL(rendered.ctaUrl!);
    expect(built.pathname, "the template did not build a confirm URL").toBe("/auth/confirm");
    const spanish = locale === "es-MX";
    expect(built.searchParams.get("lang")).toBe(spanish ? "es-MX" : null);
    if (spanish) expect(rendered.paragraphs).toContain("Este rol requiere autenticación de dos factores.");

    const response = await GET(confirmRequest(built.search));

    expect(verifyOtp).toHaveBeenCalledWith({ type: "magiclink", token_hash: GOOD_HASH });
    const location = response.headers.get("location") ?? "";
    expect(location).toBe(`https://app.crecyos.com/settings/team/accept?token=tok-abc_123${spanish ? "&lang=es-MX" : ""}`);
    // The credential does not survive into the page the recipient lands on.
    expect(location).not.toContain(GOOD_HASH);
    expect(location).not.toContain("token_hash");

    verifyOtp.mockResolvedValueOnce({ error: { message: "Expired credential." } });
    const expired = await GET(confirmRequest(built.search));
    // An expired sign-in keeps the staff invitation as the place to return to after signing in.
    const resume = new URLSearchParams({ next: `/settings/team/accept?token=tok-abc_123${spanish ? "&lang=es-MX" : ""}`, auth_error: "1" });
    if (spanish) resume.set("lang", "es-MX");
    expect(expired.headers.get("location")).toBe(`https://app.crecyos.com/login?${resume}`);
  });

  it("redeems a replay exactly once, because the second attempt fails upstream", async () => {
    // Single-use is GoTrue's guarantee, not this route's. What this route must not do is treat the
    // second attempt as a success or leak that the first one worked.
    const first = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=magiclink&next=%2Fhome`));
    expect(first.headers.get("location")).toBe("https://app.crecyos.com/home");

    verifyOtp.mockResolvedValue({ error: { message: "Token has expired or is invalid" } });
    const second = await GET(confirmRequest(`?token_hash=${GOOD_HASH}&type=magiclink&next=%2Fhome`));
    expect(second.headers.get("location")).toContain("/login?auth_error=1");
  });
});
