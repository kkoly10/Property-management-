"use client";

import Link from "next/link";
import { useActionState, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertCircle } from "lucide-react";
import { signupAction } from "@/app/(auth)/signup/actions";
import { requestSignInLinkAction } from "@/app/(auth)/login/actions";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState, type ActionState } from "@/lib/actions/state";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryPath, signupSignInNext, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { AUTH_SIGNUP_COPY, signupFeedback } from "@/lib/auth/signup-copy";
import { customerPathFrom, type CustomerPath, type PricingIntent } from "@/lib/marketing/acquisition";

const maskedEmailKey = "crecy-signup-masked-email";
const noSubscribe = () => () => {};

function maskEmail(email: FormDataEntryValue | null) {
  const match = typeof email === "string" ? /^([^@\s])[^@\s]*@([^@\s]+\.[^@\s]+)$/.exec(email) : null;
  return match ? `${match[1]}•••@${match[2]}` : null;
}

function saveMaskedEmail(masked: string | null) {
  try {
    if (masked === null) sessionStorage.removeItem(maskedEmailKey);
    else sessionStorage.setItem(maskedEmailKey, masked);
  } catch {
    // Account recovery works when this browser disables session storage.
  }
}

function maskedEmailSnapshot() {
  try {
    const value = sessionStorage.getItem(maskedEmailKey);
    return value === maskEmail(value) ? value : null;
  } catch {
    return null;
  }
}

type CheckEmailState = ActionState & { maskedEmail?: string | null };

async function resendSignupLink(previous: CheckEmailState, formData: FormData): Promise<CheckEmailState> {
  const submittedMask = maskEmail(formData.get("email"));
  const result = await requestSignInLinkAction(initialActionState, formData);
  return { ...result, maskedEmail: result.status === "success" ? submittedMask : previous.maskedEmail };
}

export function SignupCheckEmail({ locale, next }: { locale: AuthEntryLocale; next: string }) {
  const copy = AUTH_SIGNUP_COPY[locale];
  const entry = AUTH_ENTRY_COPY[locale];
  const storedMask = useSyncExternalStore(noSubscribe, maskedEmailSnapshot, () => null);
  const [resending, setResending] = useState(false);
  const [email, setEmail] = useState("");
  const [state, action] = useActionState<CheckEmailState, FormData>(resendSignupLink, initialActionState);
  const masked = state.maskedEmail === undefined ? storedMask : state.maskedEmail;
  const input = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const emailError = Boolean(state.fieldErrors?.email?.length);

  useEffect(() => {
    if (state.status === "idle" && resending) input.current?.focus();
    if (state.status === "error") input.current?.focus();
    if (state.status === "success") {
      // Persist only when the mounted check-email screen applies the result.
      if (state.maskedEmail !== undefined) saveMaskedEmail(state.maskedEmail);
      status.current?.focus();
    }
  }, [resending, state]);

  return (
    <div className="space-y-5">
      <p className="text-sm leading-6 text-muted-foreground">{copy.checkEmailInstructions(masked)}</p>
      {resending ? (
        <form action={action} className="space-y-3" noValidate>
          <input type="hidden" name="next" value={next} />
          <input type="hidden" name="lang" value={locale} />
          <Label htmlFor="resend-email">{copy.emailAddress}</Label>
          <Input ref={input} id="resend-email" name="email" type="email" autoComplete="email" required
            value={email} onChange={(event) => setEmail(event.target.value)}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? "resend-email-error" : undefined} />
          <FieldError id="resend-email-error" messages={state.fieldErrors?.email} />
          {state.message ? <p ref={status} tabIndex={-1} role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
          <SubmitButton className="w-full" pendingLabel={entry.working}>{copy.requestFreshLink}</SubmitButton>
        </form>
      ) : (
        <button type="button" onClick={() => setResending(true)} className="min-h-10 text-sm font-semibold text-primary underline underline-offset-4">
          {copy.requestFreshLink}
        </button>
      )}
    </div>
  );
}

export function SignupForm({
  locale,
  initialCustomerPath,
  pricing,
}: {
  locale: AuthEntryLocale;
  initialCustomerPath: CustomerPath | null;
  pricing: PricingIntent | null;
}) {
  const copy = AUTH_SIGNUP_COPY[locale];
  const entry = AUTH_ENTRY_COPY[locale];
  const [state, action] = useActionState(signupAction, initialActionState);
  const [email, setEmail] = useState("");
  const [customerPath, setCustomerPath] = useState(initialCustomerPath ?? "");
  const [showPassword, setShowPassword] = useState(false);
  const errorSummary = useRef<HTMLDivElement>(null);
  const emailErrors = state.fieldErrors?.email?.map((message) => signupFeedback(locale, message));
  const passwordErrors = state.fieldErrors?.password?.map((message) => signupFeedback(locale, message));
  const pathErrors = state.fieldErrors?.customerPath?.map((message) => signupFeedback(locale, message));

  useEffect(() => {
    if (state.status === "error") errorSummary.current?.focus();
  }, [state]);

  const preserveSignupChoices = useCallback((form: HTMLFormElement | null) => {
    if (!form) return;
    // React resets action forms during commit, when its delegated events are disabled.
    const resetPassword = (event: Event) => {
      event.preventDefault();
      const password = form.elements.namedItem("password");
      if (password instanceof HTMLInputElement) password.value = "";
      setShowPassword(false);
    };
    form.addEventListener("reset", resetPassword);
    return () => form.removeEventListener("reset", resetPassword);
  }, []);

  return (
    <form ref={preserveSignupChoices} action={action} onSubmit={() => saveMaskedEmail(maskEmail(email))} className="space-y-5" noValidate>
      <input type="hidden" name="lang" value={locale} />
      {pricing ? (
        <>
          <input type="hidden" name="plan" value={pricing.plan} />
          <input type="hidden" name="country" value={pricing.country} />
          <input type="hidden" name="period" value={pricing.period} />
        </>
      ) : null}
      {state.status === "error" ? (
        <div ref={errorSummary} tabIndex={-1}>
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.signupFailed}</AlertTitle>
            <AlertDescription>{state.message && signupFeedback(locale, state.message)}{state.requestId ? ` ${entry.request} ${state.requestId}.` : ""}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {initialCustomerPath ? <input type="hidden" name="customerPath" value={initialCustomerPath} /> : (
        <div>
          <Label htmlFor="customer-path">{copy.workspaceQuestion}</Label>
          <NativeSelect id="customer-path" name="customerPath" className="mt-2" required
            value={customerPath} onChange={(event) => setCustomerPath(event.target.value)}
            aria-invalid={pathErrors?.length ? true : undefined}
            aria-describedby={pathErrors?.length ? "customer-path-error" : undefined}>
            <option value="" disabled>{copy.chooseWorkspace}</option>
            <option value="self_managing">{copy.ownRentals}</option>
            <option value="property_manager">{copy.managedRentals}</option>
          </NativeSelect>
          <FieldError id="customer-path-error" messages={pathErrors} />
        </div>
      )}
      <div>
        <Label htmlFor="email">{customerPath === "property_manager" ? copy.workEmail : entry.email}</Label>
        <Input id="email" name="email" type="email" autoComplete="email" className="mt-2" required
          value={email} onChange={(event) => setEmail(event.target.value)}
          aria-invalid={emailErrors?.length ? true : undefined}
          aria-describedby={emailErrors?.length ? "signup-email-error" : undefined} />
        <FieldError id="signup-email-error" messages={emailErrors} />
      </div>
      <div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="password">{entry.password}</Label>
          <button type="button" aria-controls="password" onClick={() => setShowPassword((visible) => !visible)}
            className="min-h-8 text-sm font-semibold text-primary underline underline-offset-4">
            {showPassword ? copy.hidePassword : copy.showPassword}
          </button>
        </div>
        <Input id="password" name="password" type={showPassword ? "text" : "password"}
          autoComplete="new-password" className="mt-2" required
          aria-invalid={passwordErrors?.length ? true : undefined}
          aria-describedby={passwordErrors?.length ? "signup-password-hint signup-password-error" : "signup-password-hint"} />
        <p id="signup-password-hint" className="mt-1.5 text-xs text-muted-foreground">{entry.passwordLength}</p>
        <FieldError id="signup-password-error" messages={passwordErrors} />
      </div>
      <SubmitButton className="w-full" pendingLabel={entry.working}>{copy.createAccount}</SubmitButton>
      <p className="text-center text-sm text-muted-foreground">
        {copy.hasAccess}{" "}
        <Link href={authEntryPath("/login", locale, { next: signupSignInNext(customerPathFrom(customerPath), pricing) })}
          className="font-semibold text-primary hover:underline">
          {entry.signIn}
        </Link>
      </p>
    </form>
  );
}
