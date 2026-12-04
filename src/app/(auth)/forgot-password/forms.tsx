"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FieldError } from "@/components/forms/field-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { initialActionState } from "@/lib/actions/state";
import { requestPasswordRecovery, resetPassword } from "./actions";

export function ForgotPasswordForm() {
  const [state, action] = useActionState(requestPasswordRecovery, initialActionState);
  const [email, setEmail] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const emailErrors = state.fieldErrors?.email;

  useEffect(() => {
    if (emailErrors?.length) input.current?.focus();
    else if (state.status !== "idle") feedback.current?.focus();
  }, [emailErrors, state]);

  return (
    <form className="mt-6 space-y-5" action={action} noValidate>
      {state.message ? (
        <Alert ref={feedback} tabIndex={-1} variant={state.status === "success" ? "success" : "destructive"}
          role={state.status === "success" ? "status" : "alert"}>
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      ) : null}
      <div className="space-y-2">
        <Label htmlFor="recovery-email">Email</Label>
        <Input ref={input} id="recovery-email" name="email" type="email" autoComplete="email" required
          value={email} onChange={(event) => setEmail(event.target.value)}
          aria-invalid={emailErrors?.length ? true : undefined}
          aria-describedby={emailErrors?.length ? "recovery-email-error" : undefined} />
        <FieldError id="recovery-email-error" messages={emailErrors} />
      </div>
      <SubmitButton className="w-full">Send reset link</SubmitButton>
    </form>
  );
}

export function ResetPasswordForm({ flowId }: { flowId: string }) {
  const [state, action] = useActionState(resetPassword, initialActionState);
  const feedback = useRef<HTMLDivElement>(null);
  const passwordErrors = state.fieldErrors?.password;
  const confirmErrors = state.fieldErrors?.confirmPassword;

  useEffect(() => {
    if (state.status === "error") feedback.current?.focus();
  }, [state]);

  return (
    <form className="mt-6 space-y-5" action={action} noValidate>
      <input type="hidden" name="flowId" value={flowId} />
      {state.message ? (
        <Alert ref={feedback} tabIndex={-1} variant="destructive"><AlertDescription>{state.message}</AlertDescription></Alert>
      ) : null}
      <div className="space-y-2">
        <Label htmlFor="new-password">New password</Label>
        <Input id="new-password" autoComplete="new-password" name="password" type="password" minLength={10} required
          aria-invalid={passwordErrors?.length ? true : undefined}
          aria-describedby={passwordErrors?.length ? "reset-password-hint reset-password-error" : "reset-password-hint"} />
        <p id="reset-password-hint" className="text-xs text-muted-foreground">Use at least 10 characters.</p>
        <FieldError id="reset-password-error" messages={passwordErrors} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirm-password">Confirm new password</Label>
        <Input id="confirm-password" autoComplete="new-password" name="confirmPassword" type="password" required
          aria-invalid={confirmErrors?.length ? true : undefined}
          aria-describedby={confirmErrors?.length ? "reset-confirm-error" : undefined} />
        <FieldError id="reset-confirm-error" messages={confirmErrors} />
      </div>
      <SubmitButton className="w-full">Update password</SubmitButton>
    </form>
  );
}
