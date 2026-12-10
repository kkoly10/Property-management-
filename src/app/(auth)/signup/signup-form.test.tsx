import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { AUTH_SIGNUP_COPY } from "@/lib/auth/signup-copy";
import { signupAction } from "./actions";
import { SignupForm } from "./signup-form";

vi.mock("./actions", () => ({ signupAction: vi.fn() }));
vi.mock("@/app/(auth)/login/actions", () => ({ requestSignInLinkAction: vi.fn() }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });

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
