"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertCircle } from "lucide-react";
import { signupAction } from "@/app/(auth)/signup/actions";
import { requestSignInLinkAction } from "@/app/(auth)/login/actions";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState } from "@/lib/actions/state";
import { type CustomerPath, type PricingIntent } from "@/lib/marketing/acquisition";

const maskedEmailKey = "crecy-signup-masked-email";
const noSubscribe = () => () => {};

function maskedEmailSnapshot() {
  try {
    return sessionStorage.getItem(maskedEmailKey);
  } catch {
    return null;
  }
}

export function SignupCheckEmail({ next }: { next: string }) {
  const masked = useSyncExternalStore(noSubscribe, maskedEmailSnapshot, () => null);
  const [resending, setResending] = useState(false);
  const [email, setEmail] = useState("");
  const [state, action] = useActionState(requestSignInLinkAction, initialActionState);
  const input = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const emailError = Boolean(state.fieldErrors?.email?.length);

  useEffect(() => {
    if (state.status === "idle" && resending) input.current?.focus();
    if (state.status === "error") input.current?.focus();
    if (state.status === "success") status.current?.focus();
  }, [resending, state]);

  return (
    <div className="space-y-5">
      <p className="text-sm leading-6 text-muted-foreground">
        If a Crecy link is available{masked ? ` for ${masked}` : " for that address"}, open it to continue.
        Check your spam folder if it takes a few minutes.
      </p>
      {resending ? (
        <form action={action} className="space-y-3" noValidate>
          <input type="hidden" name="next" value={next} />
          <Label htmlFor="resend-email">Email address</Label>
          <Input ref={input} id="resend-email" name="email" type="email" autoComplete="email" required
            value={email} onChange={(event) => setEmail(event.target.value)}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? "resend-email-error" : undefined} />
          <FieldError id="resend-email-error" messages={state.fieldErrors?.email} />
          {state.message ? <p ref={status} tabIndex={-1} role={state.status === "error" ? "alert" : "status"} className="text-sm">{state.message}</p> : null}
          <SubmitButton className="w-full">Request a fresh link</SubmitButton>
        </form>
      ) : (
        <button type="button" onClick={() => setResending(true)} className="min-h-10 text-sm font-semibold text-primary underline underline-offset-4">
          Request a fresh link
        </button>
      )}
    </div>
  );
}

export function SignupForm({
  initialCustomerPath,
  pricing,
}: {
  initialCustomerPath: CustomerPath | null;
  pricing: PricingIntent | null;
}) {
  const [state, action] = useActionState(signupAction, initialActionState);
  const [email, setEmail] = useState("");
  const [customerPath, setCustomerPath] = useState(initialCustomerPath ?? "");
  const [showPassword, setShowPassword] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  const errorSummary = useRef<HTMLDivElement>(null);
  const emailErrors = state.fieldErrors?.email;
  const passwordErrors = state.fieldErrors?.password;
  const pathErrors = state.fieldErrors?.customerPath;

  useEffect(() => {
    if (state.status === "error") errorSummary.current?.focus();
  }, [state]);

  function rememberMaskedEmail() {
    try {
      sessionStorage.removeItem(maskedEmailKey);
      const match = /^([^@\s])[^@\s]*@([^@\s]+\.[^@\s]+)$/.exec(email);
      if (match) sessionStorage.setItem(maskedEmailKey, `${match[1]}•••@${match[2]}`);
    } catch {
      // Signup works when this browser disables session storage.
    }
  }

  return (
    <form action={action} onSubmit={rememberMaskedEmail} onReset={(event) => {
      // The native reset clears the workspace select after a server validation response.
      event.preventDefault();
      if (passwordInput.current) passwordInput.current.value = "";
      setShowPassword(false);
    }} className="space-y-5" noValidate>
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
            <AlertTitle>We could not create your account</AlertTitle>
            <AlertDescription>{state.message}{state.requestId ? ` Request ${state.requestId}.` : ""}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {initialCustomerPath ? <input type="hidden" name="customerPath" value={initialCustomerPath} /> : (
        <div>
          <Label htmlFor="customer-path">What would you like to manage?</Label>
          <NativeSelect id="customer-path" name="customerPath" className="mt-2" required
            value={customerPath} onChange={(event) => setCustomerPath(event.target.value)}
            aria-invalid={pathErrors?.length ? true : undefined}
            aria-describedby={pathErrors?.length ? "customer-path-error" : undefined}>
            <option value="" disabled>Choose a workspace</option>
            <option value="self_managing">My own rentals</option>
            <option value="property_manager">Rentals I manage for owners</option>
          </NativeSelect>
          <FieldError id="customer-path-error" messages={pathErrors} />
        </div>
      )}
      <div>
        <Label htmlFor="email">{customerPath === "property_manager" ? "Work email" : "Email"}</Label>
        <Input id="email" name="email" type="email" autoComplete="email" className="mt-2" required
          value={email} onChange={(event) => setEmail(event.target.value)}
          aria-invalid={emailErrors?.length ? true : undefined}
          aria-describedby={emailErrors?.length ? "signup-email-error" : undefined} />
        <FieldError id="signup-email-error" messages={emailErrors} />
      </div>
      <div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="password">Password</Label>
          <button type="button" aria-controls="password" onClick={() => setShowPassword((visible) => !visible)}
            className="min-h-8 text-sm font-semibold text-primary underline underline-offset-4">
            {showPassword ? "Hide password" : "Show password"}
          </button>
        </div>
        <Input ref={passwordInput} id="password" name="password" type={showPassword ? "text" : "password"}
          autoComplete="new-password" className="mt-2" required
          aria-invalid={passwordErrors?.length ? true : undefined}
          aria-describedby={passwordErrors?.length ? "signup-password-hint signup-password-error" : "signup-password-hint"} />
        <p id="signup-password-hint" className="mt-1.5 text-xs text-muted-foreground">Use at least 10 characters.</p>
        <FieldError id="signup-password-error" messages={passwordErrors} />
      </div>
      <SubmitButton className="w-full">Create account</SubmitButton>
      <p className="text-center text-sm text-muted-foreground">
        Already have access?{" "}
        <Link href={customerPath === "self_managing" ? "/login?next=%2Fonboarding%2Flandlord" : "/login"}
          className="font-semibold text-primary hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}
