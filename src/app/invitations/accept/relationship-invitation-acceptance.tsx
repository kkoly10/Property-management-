"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, LoaderCircle, LogIn, UserCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authEntryPath, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { relationshipInvitationPath } from "@/lib/auth/relationship-invitation-path";
import { invitationAcceptError, invitationCopy } from "./invitation-copy";

type Result = { redirectSurface?: "crecy_living" | "crecy_owner" };

export function RelationshipInvitationAcceptance({ token, signedIn, linkExpired = false, locale }: {
  token: string | null; signedIn: boolean; locale: AuthEntryLocale;
  /** Set by /auth/confirm when the emailed one-time sign-in could not be redeemed. */
  linkExpired?: boolean;
}) {
  const router = useRouter();
  const copy = invitationCopy[locale];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<Result | null>(null);

  async function accept() {
    if (!token || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/api/v1/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(invitationAcceptError(locale, body));
      } else {
        setResult(body as Result);
        router.refresh();
      }
    } catch (cause) {
      setError(locale === "en-US" && cause instanceof Error ? cause.message : copy.error);
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <Alert variant="destructive"><AlertDescription>{copy.incomplete}</AlertDescription></Alert>;
  if (!signedIn) {
    const next = relationshipInvitationPath(token, locale);
    return (
      <div className="space-y-4">
        <Alert variant={linkExpired ? "warning" : "info"}><LogIn className="h-5 w-5" /><AlertDescription>{linkExpired ? copy.linkExpired : copy.signInDetail}</AlertDescription></Alert>
        <Button asChild><Link href={authEntryPath("/login", locale, { next })}>{copy.signIn}</Link></Button>
      </div>
    );
  }
  if (result) {
    const owner = result.redirectSurface === "crecy_owner";
    const destination = owner ? "/owner" : "/home";
    const href = locale === "es-MX" ? `${destination}?lang=es-MX` : destination;
    return (
      <div className="space-y-4">
        <Alert variant="info"><CheckCircle2 className="h-5 w-5" /><AlertDescription>{owner ? copy.ownerActive : copy.residentActive}</AlertDescription></Alert>
        <Button asChild><Link href={href}>{owner ? copy.openOwnerPortal : copy.openHome}</Link></Button>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-sm leading-6 text-muted-foreground">{copy.acceptDetail}</p>
      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      <Button type="button" disabled={busy} onClick={accept}>
        {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <UserCheck className="h-4 w-4" />}
        {busy ? copy.accepting : copy.accept}
      </Button>
    </div>
  );
}
