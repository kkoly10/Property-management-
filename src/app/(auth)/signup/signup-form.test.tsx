import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { requestSignInLinkAction } from "@/app/(auth)/login/actions";
import type { ActionState } from "@/lib/actions/state";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { AUTH_SIGNUP_COPY } from "@/lib/auth/signup-copy";
import { signupAction } from "./actions";
import { SignupCheckEmail, SignupForm } from "./signup-form";

vi.mock("./actions", () => ({ signupAction: vi.fn() }));
vi.mock("@/app/(auth)/login/actions", () => ({ requestSignInLinkAction: vi.fn() }));

const maskedEmailKey = "crecy-signup-masked-email";
const originalMask = "o•••@original.example.invalid";
const replacementEmail = "new-address@replacement.example.invalid";
const replacementMask = "n•••@replacement.example.invalid";
const next = "/onboarding/continue?intent=20000000-0000-4000-8000-000000000001&path=property_manager";

afterEach(() => {
  cleanup();
  sessionStorage.removeItem(maskedEmailKey);
  vi.resetAllMocks();
});

it.each(["en-US", "es-MX"] as const)("preserves the selected %s signup path and remasks a revealed password after validation", async (locale) => {
  const copy = AUTH_SIGNUP_COPY[locale];
  const entry = AUTH_ENTRY_COPY[locale];
  vi.mocked(signupAction).mockResolvedValueOnce({ status: "error", message: AUTH_ENTRY_COPY["en-US"].checkFields,
    fieldErrors: { email: [AUTH_ENTRY_COPY["en-US"].invalidEmail], password: [AUTH_ENTRY_COPY["en-US"].passwordLength] } });
  render(<SignupForm locale={locale} initialCustomerPath={null} pricing={null} />);
  const path = screen.getByLabelText(copy.workspaceQuestion);
  fireEvent.change(path, { target: { value: "property_manager" } });
  const email = screen.getByLabelText(copy.workEmail);
  const password = screen.getByLabelText(entry.password, { exact: true });
  fireEvent.change(email, { target: { value: "invalid-email" } });
  fireEvent.change(password, { target: { value: "short" } });
  fireEvent.click(screen.getByRole("button", { name: copy.showPassword }));
  expect(password).toHaveAttribute("type", "text");
  expect(path).toHaveValue("property_manager");
  fireEvent.click(screen.getByRole("button", { name: copy.createAccount }));

  const alert = await screen.findByRole("alert");
  await waitFor(() => expect(alert.parentElement).toHaveFocus());
  expect(email).toHaveValue("invalid-email");
  expect(email).toHaveAccessibleDescription(entry.invalidEmail);
  expect(path).toHaveValue("property_manager");
  expect(password).toHaveValue("");
  expect(password).toHaveAttribute("type", "password");
  expect(screen.getByRole("button", { name: copy.showPassword })).toBeVisible();
  const values = new FormData(password.closest("form")!);
  expect(values.get("customerPath")).toBe("property_manager");
  expect(values.get("password")).toBe("");
});

it("clears and masks the password on a native reset while retaining nonsecret input", () => {
  render(<SignupForm locale="en-US" initialCustomerPath={null} pricing={null} />);
  const path = screen.getByLabelText("What would you like to manage?");
  fireEvent.change(path, { target: { value: "property_manager" } });
  const email = screen.getByLabelText("Work email");
  const password = screen.getByLabelText("Password", { exact: true });
  fireEvent.change(email, { target: { value: "synthetic@example.invalid" } });
  fireEvent.change(password, { target: { value: "synthetic-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Show password" }));
  act(() => password.closest("form")!.reset());

  expect(path).toHaveValue("property_manager");
  expect(email).toHaveValue("synthetic@example.invalid");
  expect(password).toHaveValue("");
  expect(password).toHaveAttribute("type", "password");
  expect(password).toHaveAttribute("autocomplete", "new-password");
  expect(signupAction).not.toHaveBeenCalled();
});

it.each(["en-US", "es-MX"] as const)("uses the accepted resend submission for the %s check-email destination", async (locale) => {
  const copy = AUTH_SIGNUP_COPY[locale];
  const entry = AUTH_ENTRY_COPY[locale];
  const submittedResult = Promise.withResolvers<ActionState>();
  const requestLink = vi.mocked(requestSignInLinkAction);
  requestLink.mockResolvedValueOnce({ status: "error", message: entry.checkFields, fieldErrors: { email: [entry.invalidEmail] } })
    .mockReturnValueOnce(submittedResult.promise);
  sessionStorage.setItem(maskedEmailKey, originalMask);
  render(<SignupCheckEmail locale={locale} next={next} />);

  expect(screen.getByText(copy.checkEmailInstructions(originalMask))).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: copy.requestFreshLink }));
  const email = screen.getByRole("textbox", { name: copy.emailAddress });
  await waitFor(() => expect(email).toHaveFocus());
  fireEvent.change(email, { target: { value: "invalid-email" } });
  fireEvent.click(screen.getByRole("button", { name: copy.requestFreshLink }));
  await waitFor(() => expect(email).toHaveAccessibleDescription(entry.invalidEmail));
  await waitFor(() => expect(email).toHaveFocus());
  expect(screen.getByText(copy.checkEmailInstructions(originalMask))).toBeVisible();
  expect(sessionStorage.getItem(maskedEmailKey)).toBe(originalMask);

  fireEvent.change(email, { target: { value: replacementEmail } });
  fireEvent.click(screen.getByRole("button", { name: copy.requestFreshLink }));
  await waitFor(() => expect(requestLink).toHaveBeenCalledTimes(2));
  const submission = requestLink.mock.calls[1][1];
  expect(submission.get("email")).toBe(replacementEmail);
  expect(submission.get("next")).toBe(next);
  expect(submission.get("lang")).toBe(locale);
  fireEvent.change(email, { target: { value: "edited-while-pending@other.example.invalid" } });
  expect(screen.getByText(copy.checkEmailInstructions(originalMask))).toBeVisible();
  await act(async () => submittedResult.resolve({ status: "success", message: entry.signInLinkNeutral }));

  const status = await screen.findByRole("status");
  expect(status).toHaveTextContent(entry.signInLinkNeutral);
  await waitFor(() => expect(status).toHaveFocus());
  expect(screen.getByText(copy.checkEmailInstructions(replacementMask))).toBeVisible();
  expect(sessionStorage.getItem(maskedEmailKey)).toBe(replacementMask);
  expect(email).toHaveValue("edited-while-pending@other.example.invalid");

  requestLink.mockResolvedValueOnce({ status: "error", message: entry.checkFields, fieldErrors: { email: [entry.invalidEmail] } });
  fireEvent.change(email, { target: { value: "another-invalid-email" } });
  fireEvent.click(screen.getByRole("button", { name: copy.requestFreshLink }));
  await waitFor(() => expect(email).toHaveFocus());
  expect(screen.getByText(copy.checkEmailInstructions(replacementMask))).toBeVisible();
  expect(sessionStorage.getItem(maskedEmailKey)).toBe(replacementMask);
});

it("keeps check-email instructions generic in the HTML and ignores an unmasked stored value", () => {
  const copy = AUTH_SIGNUP_COPY["es-MX"];
  const screenToRender = <SignupCheckEmail locale="es-MX" next={next} />;
  sessionStorage.setItem(maskedEmailKey, originalMask);
  const html = renderToString(screenToRender);
  expect(html).toContain(copy.checkEmailInstructions(null));
  expect(html).not.toContain(originalMask);

  sessionStorage.setItem(maskedEmailKey, replacementEmail);
  render(screenToRender);
  expect(screen.getByText(copy.checkEmailInstructions(null))).toBeVisible();
  expect(screen.queryByText(copy.checkEmailInstructions(replacementEmail))).not.toBeInTheDocument();
});

it("leaves a newer check-email mask intact if an abandoned resend finishes late", async () => {
  const copy = AUTH_SIGNUP_COPY["en-US"];
  const submittedResult = Promise.withResolvers<ActionState>();
  const requestLink = vi.mocked(requestSignInLinkAction).mockReturnValueOnce(submittedResult.promise);
  sessionStorage.setItem(maskedEmailKey, originalMask);
  const { rerender } = render(<SignupCheckEmail key={next} locale="en-US" next={next} />);
  fireEvent.click(screen.getByRole("button", { name: copy.requestFreshLink }));
  fireEvent.change(screen.getByRole("textbox", { name: copy.emailAddress }), { target: { value: replacementEmail } });
  fireEvent.click(screen.getByRole("button", { name: copy.requestFreshLink }));
  await waitFor(() => expect(requestLink).toHaveBeenCalledOnce());
  const newerNext = "/onboarding/landlord";
  const newestMask = "l•••@latest.example.invalid";
  sessionStorage.setItem(maskedEmailKey, newestMask);
  rerender(<SignupCheckEmail key={newerNext} locale="en-US" next={newerNext} />);
  await act(async () => submittedResult.resolve({ status: "success", message: AUTH_ENTRY_COPY["en-US"].signInLinkNeutral }));

  expect(sessionStorage.getItem(maskedEmailKey)).toBe(newestMask);
  expect(screen.getByText(copy.checkEmailInstructions(newestMask))).toBeVisible();
});
