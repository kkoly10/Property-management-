import { beforeEach, describe, expect, it, vi } from "vitest";

const GOOD_HASH = "abcdef0123456789abcdef0123456789";
const generateLink = vi.fn();
const deleteUser = vi.fn();
const rpc = vi.fn();
const sendViaResend = vi.fn();
const redirect = vi.fn((path: string) => {
  throw new Error(`REDIRECT:${path}`);
});

vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.10" }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: { admin: { generateLink, deleteUser } },
    rpc,
  }),
}));
vi.mock("@/lib/notifications/resend", () => ({ sendViaResend }));
vi.mock("@/lib/runtime/host", () => ({ originForAudience: () => "https://app.crecyos.com" }));
vi.mock("@/lib/notifications/sender", () => ({
  senderFor: () => ({
    from: "Crecy <notifications@mail.crecyos.com>",
    replyTo: null,
    audience: "operator",
    unsubscribable: false,
  }),
}));
vi.mock("@/lib/notifications/html-email", () => ({ renderEmailHtml: () => "<html>signup</html>" }));
vi.mock("@/lib/notifications/auth-email", () => ({
  renderAuthEmail: ({ confirmUrl }: { confirmUrl: string }) => ({
    subject: "Confirm your email address",
    body: `Confirm: ${confirmUrl}`,
    preheader: "Confirm your account",
    paragraphs: ["Confirm your account"],
    heading: "Confirm your email address",
    ctaLabel: "Confirm my email",
    ctaUrl: confirmUrl,
    securityNote: "Ignore this message if you did not sign up.",
    language: "en",
  }),
}));

const { signupAction } = await import("./actions");

function form(
  email = "new@example.com",
  password = "a-secure-password-123",
  customerPath?: "property_manager" | "self_managing" | string,
) {
  const data = new FormData();
  data.set("email", email);
  data.set("password", password);
  if (customerPath) data.set("customerPath", customerPath);
  return data;
}

beforeEach(() => {
  generateLink.mockReset();
  deleteUser.mockReset();
  rpc.mockReset();
  sendViaResend.mockReset();
  redirect.mockClear();
  deleteUser.mockResolvedValue({ data: null, error: null });
  rpc.mockResolvedValue({ data: { allowed: true }, error: null });
  sendViaResend.mockResolvedValue({ ok: true, messageId: "msg_123" });
});

describe("signup activation", () => {
  it("claims the public signup throttle before creating an auth user", async () => {
    generateLink.mockResolvedValue({
      data: { user: { id: "user-123" }, properties: { hashed_token: GOOD_HASH } },
      error: null,
    });

    await expect(signupAction({ status: "idle" }, form())).rejects.toThrow("REDIRECT:/signup?check_email=1");

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe("claim_public_signup_attempt");
    expect(rpc.mock.calls[0][1].p_email_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rpc.mock.calls[0][1].p_ip_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(generateLink.mock.invocationCallOrder[0]);
  });

  it("stops a throttled request before auth creation or email delivery", async () => {
    rpc.mockResolvedValue({ data: { allowed: false }, error: null });

    const result = await signupAction({ status: "idle" }, form());

    expect(result.status).toBe("error");
    expect(result.message).toContain("Too many signup attempts");
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendViaResend).not.toHaveBeenCalled();
  });

  it("creates a custom-email signup and sends a Crecy confirmation link to onboarding", async () => {
    generateLink.mockResolvedValue({
      data: { user: { id: "user-123" }, properties: { hashed_token: GOOD_HASH } },
      error: null,
    });

    await expect(signupAction({ status: "idle" }, form())).rejects.toThrow("REDIRECT:/signup?check_email=1");

    expect(generateLink).toHaveBeenCalledWith({
      type: "signup",
      email: "new@example.com",
      password: "a-secure-password-123",
    });
    expect(sendViaResend).toHaveBeenCalledTimes(1);
    const message = sendViaResend.mock.calls[0][0];
    const body = String(message.text);
    expect(body).toContain("https://app.crecyos.com/auth/confirm?");
    expect(body).toContain(`token_hash=${GOOD_HASH}`);
    expect(body).toContain("type=signup");
    expect(body).toContain("next=%2Fonboarding%2Forganization");
    expect(message.idempotencyKey).toMatch(/^auth-signup-/);
  });

  it("preserves self-managing intent through signup confirmation", async () => {
    generateLink.mockResolvedValue({
      data: { user: { id: "homeowner-user" }, properties: { hashed_token: GOOD_HASH } },
      error: null,
    });

    await expect(
      signupAction(
        { status: "idle" },
        form("homeowner@example.com", "a-secure-password-123", "self_managing"),
      ),
    ).rejects.toThrow("REDIRECT:/signup?check_email=1&path=self_managing");

    expect(sendViaResend).toHaveBeenCalledTimes(1);
    const message = sendViaResend.mock.calls[0][0];
    expect(String(message.text)).toContain("next=%2Fonboarding%2Flandlord");
  });

  it.each([
    ["English", "", ""],
    ["Mexican Spanish", "es-MX", "&lang=es-MX"],
  ])("stores only the pricing preference and sends an opaque receipt for %s", async (_language, locale, localeQuery) => {
    const intentId = "20000000-0000-4000-8000-000000000001";
    rpc.mockResolvedValueOnce({ data: { allowed: true }, error: null })
      .mockResolvedValueOnce({ data: intentId, error: null });
    generateLink.mockResolvedValue({
      data: { user: { id: "pricing-actor" }, properties: { hashed_token: GOOD_HASH } },
      error: null,
    });
    const data = form("pricing@example.com", "a-secure-password-123", "property_manager");
    data.set("plan", "pro");
    data.set("country", "CA");
    data.set("period", "annual");
    if (locale) data.set("lang", locale);

    await expect(signupAction({ status: "idle" }, data)).rejects.toThrow("REDIRECT:");
    expect(redirect).toHaveBeenCalledExactlyOnceWith(
      `/signup?check_email=1&path=property_manager&plan=pro&country=CA&period=annual&intent=${intentId}${localeQuery}`,
    );
    expect(generateLink).toHaveBeenCalledExactlyOnceWith({
      type: "signup", email: "pricing@example.com", password: "a-secure-password-123",
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "create_signup_pricing_intent", {
      p_actor_user_id: "pricing-actor",
      p_customer_path: "property_manager",
      p_plan: "pro",
      p_price_book: "CA",
      p_billing_period: "annual",
    });
    const body = String(sendViaResend.mock.calls[0][0].text);
    expect(body).toContain(`next=%2Fonboarding%2Fcontinue%3Fintent%3D${intentId}%26path%3Dproperty_manager`);
    expect(body).not.toContain("period=annual");
    if (localeQuery) expect(body).toContain(localeQuery);
    else expect(body).not.toContain("lang=");
  });

  it("uses an identical check-email URL shape if the account link is unavailable", async () => {
    const data = form("no-link@example.com", "a-secure-password-123", "property_manager");
    data.set("plan", "pro");
    data.set("country", "CA");
    data.set("period", "annual");
    generateLink.mockResolvedValue({ data: null, error: { code: "link_unavailable" } });
    await expect(signupAction({ status: "idle" }, data)).rejects.toThrow(/REDIRECT:\/signup\?check_email=1&path=property_manager&plan=pro&country=CA&period=annual&intent=[a-f0-9-]{36}$/);
    expect(sendViaResend).not.toHaveBeenCalled();
  });

  it("gives an existing account the same neutral completion state and sends a one-time sign-in link", async () => {
    generateLink
      .mockResolvedValueOnce({
        data: null,
        error: { code: "user_already_exists", message: "User already registered" },
      })
      .mockResolvedValueOnce({
        data: { user: { id: "existing-user" }, properties: { hashed_token: GOOD_HASH } },
        error: null,
      });

    await expect(signupAction({ status: "idle" }, form("existing@example.com"))).rejects.toThrow(
      "REDIRECT:/signup?check_email=1",
    );

    expect(generateLink).toHaveBeenNthCalledWith(2, { type: "magiclink", email: "existing@example.com" });
    expect(sendViaResend).toHaveBeenCalledTimes(1);
    const message = sendViaResend.mock.calls[0][0];
    expect(String(message.text)).toContain("type=magiclink");
    expect(String(message.text)).toContain("next=%2Fapp");
    expect(message.idempotencyKey).toMatch(/^auth-magiclink-/);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("preserves landlord intent for an existing account without selecting a workspace", async () => {
    generateLink
      .mockResolvedValueOnce({
        data: null,
        error: { code: "user_already_exists", message: "User already registered" },
      })
      .mockResolvedValueOnce({
        data: { user: { id: "existing-homeowner" }, properties: { hashed_token: GOOD_HASH } },
        error: null,
      });

    await expect(
      signupAction(
        { status: "idle" },
        form("existing-homeowner@example.com", "a-secure-password-123", "self_managing"),
      ),
    ).rejects.toThrow("REDIRECT:/signup?check_email=1&path=self_managing");

    const message = sendViaResend.mock.calls[0][0];
    expect(String(message.text)).toContain("type=magiclink");
    expect(String(message.text)).toContain("next=%2Fonboarding%2Flandlord");
  });

  it("sends separate mail intents when the same account requests fresh links", async () => {
    const anotherHash = "0123456789abcdef0123456789abcdef";
    for (const hashed_token of [GOOD_HASH, anotherHash]) {
      generateLink
        .mockResolvedValueOnce({ data: null, error: { code: "email_exists" } })
        .mockResolvedValueOnce({ data: { user: { id: "existing-user" }, properties: { hashed_token } }, error: null });
      await expect(signupAction({ status: "idle" }, form("existing@example.com"))).rejects.toThrow("REDIRECT:/signup?check_email=1");
    }
    expect(sendViaResend).toHaveBeenCalledTimes(2);
    const [first, second] = sendViaResend.mock.calls.map(([message]) => message);
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
    expect(first.text).toContain(GOOD_HASH);
    expect(second.text).toContain(anotherHash);
  });

  it("does not expose an existing account when its recovery link cannot be minted", async () => {
    generateLink
      .mockResolvedValueOnce({
        data: null,
        error: { code: "email_exists", message: "A user with this email already exists" },
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: "unexpected_failure", message: "provider unavailable" },
      });

    await expect(signupAction({ status: "idle" }, form("existing@example.com"))).rejects.toThrow(
      "REDIRECT:/signup?check_email=1",
    );

    expect(sendViaResend).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("retries a transient provider failure with the same idempotent message", async () => {
    generateLink.mockResolvedValue({
      data: { user: { id: "user-retry" }, properties: { hashed_token: GOOD_HASH } },
      error: null,
    });
    sendViaResend
      .mockResolvedValueOnce({ ok: false, code: "MAIL_PROVIDER_UNREACHABLE", detail: "timeout", retryable: true })
      .mockResolvedValueOnce({ ok: true, messageId: "msg_retry" });

    await expect(signupAction({ status: "idle" }, form())).rejects.toThrow("REDIRECT:/signup?check_email=1");

    expect(sendViaResend).toHaveBeenCalledTimes(2);
    expect(sendViaResend.mock.calls[0][0]).toEqual(sendViaResend.mock.calls[1][0]);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("keeps a pending identity after a rejected send and returns a neutral result", async () => {
    generateLink.mockResolvedValue({
      data: { user: { id: "user-fail" }, properties: { hashed_token: GOOD_HASH } },
      error: null,
    });
    sendViaResend.mockResolvedValue({
      ok: false,
      code: "MAIL_PROVIDER_REJECTED",
      detail: "bad destination",
      retryable: false,
    });

    await expect(signupAction({ status: "idle" }, form())).rejects.toThrow("REDIRECT:/signup?check_email=1");
    expect(deleteUser).not.toHaveBeenCalled();
    expect(sendViaResend).toHaveBeenCalledTimes(1);
  });

  it("keeps a pending identity when both provider acknowledgements are unknown", async () => {
    generateLink.mockResolvedValue({
      data: { user: { id: "user-pending" }, properties: { hashed_token: GOOD_HASH } },
      error: null,
    });
    sendViaResend.mockResolvedValue({
      ok: false, code: "MAIL_PROVIDER_UNREACHABLE", detail: "timeout", retryable: true,
    });
    await expect(signupAction({ status: "idle" }, form())).rejects.toThrow("REDIRECT:/signup?check_email=1");
    expect(sendViaResend).toHaveBeenCalledTimes(2);
    expect(sendViaResend.mock.calls[0][0]).toEqual(sendViaResend.mock.calls[1][0]);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("never sends a malformed Supabase credential", async () => {
    generateLink.mockResolvedValue({
      data: { user: { id: "user-bad-hash" }, properties: { hashed_token: "short" } },
      error: null,
    });

    await expect(signupAction({ status: "idle" }, form())).rejects.toThrow("REDIRECT:/signup?check_email=1");
    expect(sendViaResend).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });
});
