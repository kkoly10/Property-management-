import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { passwordRecoveryUrl } from "./password-recovery";
import { sendAgreementSignInLink, sendAuthLink } from "./send-auth-link";

const { send, agreementLink } = vi.hoisted(() => ({ send: vi.fn(), agreementLink: vi.fn() }));
vi.mock("@/lib/notifications/resend", () => ({ sendViaResend: send }));
vi.mock("@/lib/auth/agreement-sign-in-link", () => ({ createAgreementSignInLink: agreementLink }));

const tokenHash = "f".repeat(64);
const email = "fixture@example.invalid";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.crecyos.com");
  vi.stubEnv("NEXT_PUBLIC_OWNER_ORIGIN", "https://owner.crecyos.com");
  vi.stubEnv("NEXT_PUBLIC_LIVING_ROOT_DOMAIN", "crecyliving.com");
  vi.stubEnv("CRECY_PASSWORD_RECOVERY_SECRET", "local-test-purpose-bound-proof");
  send.mockResolvedValue({ ok: true, messageId: "fixture-delivery" });
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  { locale: undefined, language: "en", subject: "Reset your Crecy password", button: "Choose a new password" },
  { locale: "es-MX", language: "es", subject: "Restablece tu contraseña de Crecy", button: "Elegir una contraseña nueva" },
] as const)("renders a $language recovery email with the exact owner destination and proof", async ({ locale, language, subject, button }) => {
  const expected = passwordRecoveryUrl("https://owner.crecyos.com", tokenHash);
  if (locale) expected.searchParams.set("lang", locale);

  await sendAuthLink({ email, actionType: "recovery", audience: "owner", tokenHash, locale });

  expect(send).toHaveBeenCalledOnce();
  const [message] = send.mock.calls[0];
  expect(message).toMatchObject({ to: email, subject, tags: [
    { name: "auth_action", value: "recovery" }, { name: "audience", value: "owner" },
  ] });
  expect(message.text).toContain(`${button}: ${expected}`);
  expect(message.html).toContain(`<html lang="${language}">`);
  expect(message.html).toContain(button);
  expect(message.html).toContain(`href="${expected.toString().replaceAll("&", "&amp;")}"`);
  expect(message.idempotencyKey).toMatch(/^auth-recovery-/);
});

it("adds the exact setup destination to an app-issued Spanish recovery email", async () => {
  const next = "/onboarding/continue?intent=20000000-0000-4000-8000-000000000001&path=property_manager";
  const expected = passwordRecoveryUrl("https://app.crecyos.com", tokenHash);
  expected.searchParams.set("next", next);
  expected.searchParams.set("lang", "es-MX");

  await sendAuthLink({ email, actionType: "recovery", audience: "operator", tokenHash, locale: "es-MX", next });

  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    subject: "Restablece tu contraseña de Crecy",
    text: expect.stringContaining(`Elegir una contraseña nueva: ${expected}`),
  }));
});

it("keeps the agreement sign-in email in English with its resident audience and exact destination", async () => {
  const agreementId = "10000000-0000-4000-8000-000000000001";
  const invitationHash = "a".repeat(64);
  const destination = `https://crecyliving.com/documents/agreements/${agreementId}/claim#sign_in=mock.local`;
  agreementLink.mockReturnValue(new URL(destination));

  expect(await sendAgreementSignInLink({ email, tokenHash, invitationHash, agreementId })).toBe(true);
  expect(agreementLink).toHaveBeenCalledExactlyOnceWith("https://crecyliving.com", { agreementId, invitationHash, tokenHash });
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    to: email, subject: "Your Crecy sign-in link", text: expect.stringContaining(`Sign in: ${destination}`),
    html: expect.stringContaining('<html lang="en">'),
    tags: [{ name: "auth_action", value: "magiclink" }, { name: "audience", value: "resident" }],
  }));
});

it("reuses Spanish sign-in copy and adds only a presentation query before the existing agreement proof", async () => {
  const agreementId = "10000000-0000-4000-8000-000000000001";
  const invitationHash = "a".repeat(64);
  const url = new URL(`https://crecyliving.com/documents/agreements/${agreementId}/claim#sign_in=synthetic.local`);
  agreementLink.mockReturnValue(url);
  expect(await sendAgreementSignInLink({ email, tokenHash, invitationHash, agreementId, locale: "es-MX" })).toBe(true);
  expect(agreementLink).toHaveBeenCalledExactlyOnceWith("https://crecyliving.com", { agreementId, invitationHash, tokenHash });
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    to: email, subject: "Tu enlace de acceso a Crecy",
    text: expect.stringContaining(`/documents/agreements/${agreementId}/claim?lang=es-MX#sign_in=synthetic.local`),
    html: expect.stringContaining('<html lang="es">'),
  }));
});
