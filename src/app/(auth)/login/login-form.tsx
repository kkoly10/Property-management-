"use client";

import Link from "next/link";
import { AlertCircle, CheckCircle2, Mail } from "lucide-react";
import { useActionState, useEffect, useRef, useState } from "react";
import { loginAction, requestSignInLinkAction } from "@/app/(auth)/login/actions";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { initialActionState } from "@/lib/actions/state";

/**
 * Two ways in, because one of them was impossible for a whole class of user.
 *
 * Residents and owners may start with an email link before they set a password.
 */
export function LoginForm({ next, emailLabel, showTrialLink, resumeSignup = false }: {
  next?: string;
  emailLabel: string;
  showTrialLink: boolean;
  resumeSignup?: boolean;
}) {
  const [mode, setMode] = useState<"password" | "link">(resumeSignup ? "link" : "password");
  const [state, action] = useActionState(loginAction, initialActionState);
  const [linkState, linkAction] = useActionState(requestSignInLinkAction, initialActionState);
  const [email, setEmail] = useState("");
  const emailInput = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const emailErrors = state.fieldErrors?.email;
  const passwordErrors = state.fieldErrors?.password;
  const linkEmailErrors = linkState.fieldErrors?.email;
  const activeState = mode === "link" ? linkState : state;

  useEffect(() => {
    if (mode === "link" && activeState.fieldErrors?.email?.length) emailInput.current?.focus();
    else if (activeState.status !== "idle") feedback.current?.focus();
  }, [activeState, mode]);
  // No client-side default: an absent `next` is resolved on the server from the request host, so a
  // resident is never handed the operator workspace as a landing page.
  const target = next ?? "";

  if (mode === "link") {
    return (
      <form key="email-link" action={linkAction} className="space-y-5" noValidate>
        <input type="hidden" name="next" value={target} />
        {linkState.status === "success" ? (
          <Alert ref={feedback} tabIndex={-1} variant="success" role="status">
            <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>Check your email</AlertTitle>
            <AlertDescription>{linkState.message}</AlertDescription>
          </Alert>
        ) : null}
        {linkState.status === "error" ? (
          <Alert ref={feedback} tabIndex={-1} variant="destructive">
            <AlertCircle aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>We could not send the link</AlertTitle>
            <AlertDescription>{linkState.message}</AlertDescription>
          </Alert>
        ) : null}
        <div>
          <Label htmlFor="link-email">Email</Label>
          <Input ref={emailInput} id="link-email" name="email" type="email" autoComplete="email" className="mt-2" required
            value={email} onChange={(event) => setEmail(event.target.value)}
            aria-invalid={linkEmailErrors?.length ? true : undefined}
            aria-describedby={linkEmailErrors?.length ? "login-link-email-error login-link-email-hint" : "login-link-email-hint"} />
          <FieldError id="login-link-email-error" messages={linkEmailErrors} />
          <p id="login-link-email-hint" className="mt-2 text-sm text-muted-foreground">{resumeSignup ? "Use the address you entered at signup." : "Use the address tied to your Crecy account."}</p>
        </div>
        <SubmitButton className="w-full"><Mail className="h-4 w-4" />Email me a sign-in link</SubmitButton>
        <p className="text-center text-sm text-muted-foreground">
          <button type="button" onClick={() => setMode("password")} className="font-semibold text-primary hover:underline">Sign in with a password instead</button>
        </p>
      </form>
    );
  }

  return (
    <form key="password" action={action} className="space-y-5" noValidate>
      <input type="hidden" name="next" value={target} />
      {state.status === "error" ? (
        <Alert ref={feedback} tabIndex={-1} variant="destructive">
          <AlertCircle aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>We could not sign you in</AlertTitle>
          <AlertDescription>{state.message}{state.requestId ? ` Request ${state.requestId}.` : ""}</AlertDescription>
        </Alert>
      ) : null}
      <div>
        <Label htmlFor="email">{emailLabel}</Label>
        <Input id="email" name="email" type="email" autoComplete="email" className="mt-2" required
          value={email} onChange={(event) => setEmail(event.target.value)}
          aria-invalid={emailErrors?.length ? true : undefined}
          aria-describedby={emailErrors?.length ? "login-email-error" : undefined} />
        <FieldError id="login-email-error" messages={emailErrors} />
      </div>
      <div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="password">Password</Label>
          <Link href="/forgot-password" className="text-sm font-semibold text-primary hover:underline">Forgot password?</Link>
        </div>
        <Input id="password" name="password" type="password" autoComplete="current-password" className="mt-2" required
          aria-invalid={passwordErrors?.length ? true : undefined}
          aria-describedby={passwordErrors?.length ? "login-password-error" : undefined} />
        <FieldError id="login-password-error" messages={passwordErrors} />
      </div>
      <SubmitButton className="w-full">Sign in</SubmitButton>
      <p className="text-center text-sm text-muted-foreground">
        <button type="button" onClick={() => setMode("link")} className="font-semibold text-primary hover:underline">Email me a sign-in link instead</button>
      </p>
      {showTrialLink ? (
        <p className="text-center text-sm text-muted-foreground">Need an account? <Link href="/signup" className="font-semibold text-primary hover:underline">Start a trial</Link></p>
      ) : null}
    </form>
  );
}
