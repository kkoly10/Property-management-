"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { prospectTourReference } from "@/lib/rental-conversation";
import { forgetVerificationToken, takeVerificationToken } from "../../verification-token";

type Result = { verified: boolean; tourReference?: string | null; message?: string };

const SCOPE = "tour";

export function TourVerification() {
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "busy" | "success" | "error" | "expired">("loading");
  const [message, setMessage] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);

  useEffect(() => {
    let canceled = false;
    queueMicrotask(() => {
      if (canceled) return;
      // Removes the fragment from the address bar but remembers the token for this tab, so a
      // refresh before or after verifying does not turn a working link into an error.
      const found = takeVerificationToken(SCOPE, ["token"]);
      if (!found) {
        setState("expired");
        return;
      }
      setToken(found.value);
      setState("ready");
    });
    return () => { canceled = true; };
  }, []);

  async function verify() {
    if (!token || state === "busy" || state === "success") return;
    setState("busy");
    setMessage(null);
    try {
      const response = await fetch("/api/v1/rental-tours/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const result = await response.json().catch(() => null) as Result | null;
      if (!response.ok) {
        setState("error");
        setMessage(result?.message ?? "Verification is temporarily unavailable.");
        return;
      }
      if (result?.verified !== true) {
        forgetVerificationToken(SCOPE);
        setToken(null);
        setState("expired");
        return;
      }
      setReference(typeof result.tourReference === "string" ? result.tourReference : null);
      setState("success");
    } catch {
      setState("error");
      setMessage("Verification is temporarily unavailable. You can retry this page.");
    }
  }

  if (state === "loading") {
    return <p className="text-sm text-muted-foreground">Preparing verification…</p>;
  }

  if (state === "expired") {
    return (
      <Alert variant="destructive">
        <AlertTitle>This link expired — request a new one</AlertTitle>
        <AlertDescription>
          This verification link has expired or is no longer valid. Links work for 60 minutes.
          Open the landlord&apos;s listing link again and send your tour request again to get a new email.
        </AlertDescription>
      </Alert>
    );
  }

  if (state === "success") {
    const safeReference = prospectTourReference.safeParse(reference);
    return (
      <Alert>
        <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
        <AlertTitle>Your tour request is verified</AlertTitle>
        <AlertDescription>
          The landlord can now see your preferred times. Your tour is not confirmed until the landlord confirms one.
          {reference ? <> Reference <span className="font-mono">{reference}</span>.</> : null}
          {safeReference.success ? <Link
            className="mt-2 block w-fit underline underline-offset-4"
            href={`/inquiries/conversation?ref=${encodeURIComponent(safeReference.data)}`}>Manage or change this tour</Link> : null}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-4">
      {state === "error" && message ? (
        <Alert variant="destructive">
          <AlertTitle>Verification not completed</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}
      <Button type="button" onClick={verify} disabled={!token || state === "busy"}>
        {state === "busy" ? "Verifying…" : "Verify my email"}
      </Button>
      <p className="text-xs leading-5 text-muted-foreground">
        This page does not verify automatically. Email-link previews and scanners cannot request a tour by opening the page.
      </p>
    </div>
  );
}
