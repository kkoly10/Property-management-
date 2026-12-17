"use client";

import Link from "next/link";
import { AlertCircle, CheckCircle2, Mail } from "lucide-react";
import { useActionState, useEffect, useRef, useState } from "react";
import { loginAction, requestSignInLinkAction, type LoginActionState } from "@/app/(auth)/login/actions";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { initialActionState } from "@/lib/actions/state";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryPath, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { UNCONFIRMED_EMAIL_COPY } from "./unconfirmed-email-copy";

/**
 * Two ways in, because one of them was impossible for a whole class of user.
 *
 * Residents and owners may start with an email link before they set a password.
 */
export function LoginForm({ locale, next, emailLabel, showTrialLink, resumeSignup = false }: {
  locale: AuthEntryLocale;
  next?: string;
  emailLabel: string;
  showTrialLink: boolean;
  resumeSignup?: boolean;
}) {
  const copy = AUTH_ENTRY_COPY[locale];
  const unconfirmed = UNCONFIRMED_EMAIL_COPY[locale];
  const [mode, setMode] = useState<"password" | "link">(resumeSignup ? "link" : "password");
  const [state, action] = useActionState<LoginActionState, FormData>(loginAction, initialActionState);
  const [linkState, linkAction] = useActionState(requestSignInLinkAction, initialActionState);
  const [email, setEmail] = useState("");
  const emailInput = useRef<HTMLInputElement>(null);
  const focusEmailAfterSwitch = useRef(false);
  const feedback = useRef<HTMLDivElement>(null);
  const emailErrors = state.fieldErrors?.email;
  const passwordErrors = state.fieldErrors?.password;
  const linkEmailErrors = linkState.fieldErrors?.email;
  const activeState = mode === "link" ? linkState : state;

  useEffect(() => {
    if (focusEmailAfterSwitch.current) {
      focusEmailAfterSwitch.current = false;
      emailInput.current?.focus();
      return;
    }
    if (mode === "link" && activeState.fieldErrors?.email?.length) emailInput.current?.focus();
    else if (activeState.status !== "idle") feedback.current?.focus();
  }, [activeState, mode]);

  function switchMode(nextMode: typeof mode) {
    focusEmailAfterSwitch.current = true;
    setMode(nextMode);
  }

  // No client-side default: an absent `next` is resolved on the server from the request host, so a
  // resident is never handed the operator workspace as a landing page.
  const target = next ?? "";

  if (mode === "link") {
    return (
      <form key="email-link" action={linkAction} className="space-y-5" noValidate>
        <input type="hidden" name="next" value={target} />
        <input type="hidden" name="lang" value={locale} />
        {linkState.status === "success" ? (
          <Alert ref={feedback} tabIndex={-1} variant="success" role="status">
            <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.checkEmail}</AlertTitle>
            <AlertDescription>{linkState.message}</AlertDescription>
          </Alert>
        ) : null}
        {linkState.status === "error" ? (
          <Alert ref={feedback} tabIndex={-1} variant="destructive">
            <AlertCircle aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.linkFailed}</AlertTitle>
            <AlertDescription>{linkState.message}</AlertDescription>
          </Alert>
        ) : null}
        <div>
          <Label htmlFor="link-email">{copy.email}</Label>
          <Input ref={emailInput} id="link-email" name="email" type="email" autoComplete="email" className="mt-2" required
            value={email} onChange={(event) => setEmail(event.target.value)}
            aria-invalid={linkEmailErrors?.length ? true : undefined}
            aria-describedby={linkEmailErrors?.length ? "login-link-email-error login-link-email-hint" : "login-link-email-hint"} />
          <FieldError id="login-link-email-error" messages={linkEmailErrors} />
          <p id="login-link-email-hint" className="mt-2 text-sm text-muted-foreground">{resumeSignup ? copy.useSignupAddress : copy.useAccountAddress}</p>
        </div>
        <SubmitButton className="w-full" pendingLabel={copy.working}><Mail className="h-4 w-4" />{copy.signInUsingLink}</SubmitButton>
        <p className="text-center text-sm text-muted-foreground">
          <button type="button" onClick={() => switchMode("password")} className="font-semibold text-primary hover:underline">{copy.signInUsingPasswordInstead}</button>
        </p>
      </form>
    );
  }

  return (
    <form key="password" action={action} className="space-y-5" noValidate>
      <input type="hidden" name="next" value={target} />
      <input type="hidden" name="lang" value={locale} />
      {state.status === "error" && state.unconfirmedEmail ? (
        <Alert ref={feedback} tabIndex={-1} variant="warning">
          <Mail aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{unconfirmed.title}</AlertTitle>
          <AlertDescription>
            <p>{state.message}</p>
            <button type="button" onClick={() => switchMode("link")} className="mt-2 font-semibold underline underline-offset-4">{unconfirmed.action}</button>
          </AlertDescription>
        </Alert>
      ) : state.status === "error" ? (
        <Alert ref={feedback} tabIndex={-1} variant="destructive">
          <AlertCircle aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>{copy.signInFailed}</AlertTitle>
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      ) : null}
      <div>
        <Label htmlFor="email">{emailLabel}</Label>
        <Input ref={emailInput} id="email" name="email" type="email" autoComplete="email" className="mt-2" required
          value={email} onChange={(event) => setEmail(event.target.value)}
          aria-invalid={emailErrors?.length ? true : undefined}
          aria-describedby={emailErrors?.length ? "login-email-error" : undefined} />
        <FieldError id="login-email-error" messages={emailErrors} />
      </div>
      <div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="password">{copy.password}</Label>
          <Link href={authEntryPath("/forgot-password", locale, { next })} className="text-sm font-semibold text-primary hover:underline">{copy.forgotPassword}</Link>
        </div>
        <Input id="password" name="password" type="password" autoComplete="current-password" className="mt-2" required
          aria-invalid={passwordErrors?.length ? true : undefined}
          aria-describedby={passwordErrors?.length ? "login-password-error" : undefined} />
        <FieldError id="login-password-error" messages={passwordErrors} />
      </div>
      <SubmitButton className="w-full" pendingLabel={copy.working}>{copy.signIn}</SubmitButton>
      <p className="text-center text-sm text-muted-foreground">
        <button type="button" onClick={() => switchMode("link")} className="font-semibold text-primary hover:underline">{copy.signInUsingLinkInstead}</button>
      </p>
      {showTrialLink ? (
        <p className="text-center text-sm text-muted-foreground">{copy.needAccount} <Link href={authEntryPath("/signup", locale)} className="font-semibold text-primary hover:underline">{copy.startTrial}</Link></p>
      ) : null}
    </form>
  );
}
