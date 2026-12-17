import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loginAction, requestSignInLinkAction } from "@/app/(auth)/login/actions";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { LoginForm } from "./login-form";
import { UNCONFIRMED_EMAIL_COPY } from "./unconfirmed-email-copy";

vi.mock("@/app/(auth)/login/actions", () => ({ loginAction: vi.fn(), requestSignInLinkAction: vi.fn() }));

afterEach(cleanup);

const next = "/onboarding/organization?path=property_manager";

describe("choosing a sign-in method", () => {
  it.each(["en-US", "es-MX"] as const)("focuses the chosen %s form and retains the email and workspace destination", (locale) => {
    const copy = AUTH_ENTRY_COPY[locale];
    const emailLabel = locale === "es-MX" ? "Correo de trabajo" : "Work email";
    const { container } = render(<LoginForm locale={locale} next={next} emailLabel={emailLabel} showTrialLink />);
    expect(document.activeElement).toBe(document.body);
    const email = screen.getByRole("textbox", { name: emailLabel });
    fireEvent.change(email, { target: { value: "fixture@example.invalid" } });
    fireEvent.change(screen.getByLabelText(copy.password, { exact: true }), { target: { value: "fixture-password" } });

    fireEvent.click(screen.getByRole("button", { name: copy.signInUsingLinkInstead }));

    const linkEmail = screen.getByRole("textbox", { name: copy.email });
    expect(linkEmail).toHaveFocus();
    expect(linkEmail).toHaveValue("fixture@example.invalid");
    expect(container.querySelector('input[name="next"]')).toHaveValue(next);
    expect(container.querySelector('input[name="lang"]')).toHaveValue(locale);

    fireEvent.click(screen.getByRole("button", { name: copy.signInUsingPasswordInstead }));

    const returnedEmail = screen.getByRole("textbox", { name: emailLabel });
    expect(returnedEmail).toHaveFocus();
    expect(returnedEmail).toHaveValue("fixture@example.invalid");
    expect(screen.getByLabelText(copy.password, { exact: true })).toHaveValue("");
    expect(container.querySelector('input[name="next"]')).toHaveValue(next);
    expect(loginAction).not.toHaveBeenCalled();
    expect(requestSignInLinkAction).not.toHaveBeenCalled();
  });

  it.each([
    ["en-US", "/signup"],
    ["es-MX", "/signup?lang=es-MX"],
  ] as const)("carries only %s presentation to the operator's signup link", (locale, href) => {
    render(<LoginForm locale={locale} next={next} emailLabel="Email" showTrialLink />);
    expect(screen.getByRole("link", { name: AUTH_ENTRY_COPY[locale].startTrial })).toHaveAttribute("href", href);
  });

  it("focuses the email when switching back to a form with earlier validation feedback", async () => {
    const copy = AUTH_ENTRY_COPY["en-US"];
    vi.mocked(loginAction).mockResolvedValueOnce({ status: "error", message: copy.checkFields });
    render(<LoginForm locale="en-US" emailLabel="Work email" showTrialLink />);
    fireEvent.click(screen.getByRole("button", { name: copy.signIn }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: copy.signInUsingLinkInstead }));
    fireEvent.click(screen.getByRole("button", { name: copy.signInUsingPasswordInstead }));

    expect(screen.getByRole("textbox", { name: "Work email" })).toHaveFocus();
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it.each(["en-US", "es-MX"] as const)("offers the %s email link when the password is right but the email is unconfirmed", async (locale) => {
    const copy = AUTH_ENTRY_COPY[locale];
    const unconfirmed = UNCONFIRMED_EMAIL_COPY[locale];
    vi.mocked(loginAction).mockResolvedValueOnce({ status: "error", message: unconfirmed.message, unconfirmedEmail: true });
    render(<LoginForm locale={locale} emailLabel="Email" showTrialLink />);
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "fixture@example.invalid" } });
    fireEvent.click(screen.getByRole("button", { name: copy.signIn }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(unconfirmed.title);
    expect(alert).not.toHaveTextContent(copy.signInFailed);

    fireEvent.click(screen.getByRole("button", { name: unconfirmed.action }));
    const linkEmail = screen.getByRole("textbox", { name: copy.email });
    expect(linkEmail).toHaveFocus();
    expect(linkEmail).toHaveValue("fixture@example.invalid");
  });

  it("keeps the invite-only surface gated when switching sign-in methods", () => {
    const copy = AUTH_ENTRY_COPY["es-MX"];
    render(<LoginForm locale="es-MX" emailLabel={copy.email} showTrialLink={false} resumeSignup />);
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(screen.getByRole("button", { name: copy.signInUsingPasswordInstead }));

    expect(screen.queryByRole("link", { name: copy.startTrial })).not.toBeInTheDocument();
  });
});
