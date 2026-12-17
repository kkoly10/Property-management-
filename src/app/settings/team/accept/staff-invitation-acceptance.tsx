"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, LoaderCircle, LogIn, UserCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authEntryPath, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { staffInvitationPath } from "@/lib/auth/staff-invitation-path";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";
import { staffInvitationAcceptError, staffInvitationCopy } from "./staff-invitation-copy";

type StaffInvitationAcceptanceProps = { token: string | null; signedIn: boolean; locale: AuthEntryLocale };

export function StaffInvitationAcceptance({ token, signedIn, locale }: StaffInvitationAcceptanceProps) {
  const router = useRouter();
  const copy = staffInvitationCopy[locale];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [complete, setComplete] = useState(false);

  async function accept() {
    if (!token || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/api/v1/staff/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        setError(staffInvitationAcceptError(locale, result));
      } else {
        setComplete(true);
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
    const next = staffInvitationPath(token, locale);
    return (
      <div className="space-y-4">
        <Alert variant="info"><LogIn className="h-5 w-5" /><AlertDescription>{copy.signInDetail}</AlertDescription></Alert>
        <Button asChild><Link href={authEntryPath("/login", locale, { next })}>{copy.signIn}</Link></Button>
      </div>
    );
  }
  if (complete) {
    return (
      <div className="space-y-4">
        <Alert variant="info"><CheckCircle2 className="h-5 w-5" /><AlertDescription>{copy.active}</AlertDescription></Alert>
        <Button asChild><Link href={workspaceHomePath(locale)}>{copy.openApp}</Link></Button>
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
