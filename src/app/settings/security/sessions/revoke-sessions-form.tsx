"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { sessionCopy } from "../security-copy";
import { revokeOtherSessionsAction } from "./actions";

export function RevokeSessionsForm({ sessionId, verificationHref, locale }: {
  sessionId: string; verificationHref: string; locale: AuthEntryLocale;
}) {
  const copy = sessionCopy[locale];
  const [state, submit, pending] = useActionState(revokeOtherSessionsAction, "idle");
  if (state === "revoked") return <Alert variant="success">
    <AlertTitle>{copy.revoked}</AlertTitle>
    <AlertDescription>{copy.retained}</AlertDescription>
  </Alert>;

  if (state === "verification_required") return <div className="space-y-3">
    <p role="status" className="text-sm text-muted-foreground">{copy.expired}</p>
    <Button asChild><Link href={verificationHref}>{copy.verify}</Link></Button>
  </div>;

  const message = Object.hasOwn(copy.errors, state) ? copy.errors[state as keyof typeof copy.errors] : undefined;

  return <form action={submit} className="space-y-4">
    <input type="hidden" name="sessionId" value={sessionId} />
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name="confirmation" value="revoke" required disabled={pending} className="mt-1" />
      {copy.confirm}
    </label>
    {message && <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>}
    <Button variant="destructive" type="submit" disabled={pending}>
      {pending ? copy.submitting : copy.submit}
    </Button>
  </form>;
}
