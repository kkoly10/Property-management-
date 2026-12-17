"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { participantAgreementClaimPath, participantAgreementPath } from "@/lib/auth/participant-agreement-path";
import { PARTICIPANT_AGREEMENT_COPY } from "./participant-agreement-copy";

const claim = z.object({ agreementId: z.uuid(), claimed: z.literal(true), replayed: z.boolean() });

type ClaimMessage = "claimInvalid" | "claimMail" | "claimLinkUnavailable" | "claimUnavailable" | "claimError";

export function AgreementClaim({ agreementId, initialLocale = "en-US" }: { agreementId?: string; initialLocale?: AuthEntryLocale }) {
  const router = useRouter();
  const [locale, setLocale] = useState(initialLocale);
  const copy = PARTICIPANT_AGREEMENT_COPY[locale];
  const inFlight = useRef(false);
  const [token, setToken] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "busy" | "mail" | "error">("loading");
  const [message, setMessage] = useState<ClaimMessage | null>(null);
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => {
      if (disposed) return;
      const fragment = window.location.hash;
      const parameters = new URLSearchParams(fragment.slice(1));
      const raw = parameters.get("token");
      const proof = parameters.get("sign_in");
      if (fragment) window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (agreementId && (!fragment || (proof && proof.length <= 1100 && parameters.getAll("sign_in").length === 1))) {
        if (proof) setSignIn(proof);
        setState("ready");
      } else if (!agreementId && raw && /^[0-9a-f]{64}$/.test(raw) && parameters.getAll("token").length === 1) {
        setToken(raw);
        setState("ready");
      } else {
        setState("error");
        setMessage("claimInvalid");
      }
    });
    return () => { disposed = true; };
  }, [agreementId]);

  function switchLanguage() {
    if (state === "loading" || inFlight.current) return;
    const next = locale === "es-MX" ? "en-US" : "es-MX";
    // The already scrubbed credential stays in memory. Changing copy does not reload or resubmit.
    window.history.replaceState(null, "", participantAgreementClaimPath(next, agreementId));
    setLocale(next);
  }

  async function open() {
    if (inFlight.current || (!agreementId && !token)) return;
    inFlight.current = true;
    setState("busy");
    setMessage(null);
    try {
      const claimPath = "/api/v1/rental-agreements/claim?surface=participant";
      const response = await fetch(locale === "es-MX" ? `${claimPath}&lang=es-MX` : claimPath, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(agreementId ? (signIn ? { agreementId, signIn } : { agreementId }) : { token }),
      });
      const data = await response.json();
      const receipt = claim.safeParse(data);
      if (response.ok && receipt.success && (!agreementId || receipt.data.agreementId === agreementId)) {
        setToken(null);
        setSignIn(null);
        router.replace(participantAgreementPath(locale, receipt.data.agreementId));
        return;
      }
      if (response.status === 202 && data?.emailRequested === true && !agreementId) {
        setState("mail");
        setMessage("claimMail");
        return;
      }
      setState("error");
      setMessage(response.status === 404 ? (signIn ? "claimLinkUnavailable" : "claimUnavailable") : "claimError");
    } catch {
      setState("error");
      setMessage("claimError");
    } finally {
      inFlight.current = false;
    }
  }

  return <div lang={locale} className="mx-auto max-w-xl space-y-4">
    <Button type="button" variant="outline" lang={locale === "es-MX" ? "en" : "es-MX"}
      disabled={state === "loading" || state === "busy"} onClick={switchLanguage}>
      {locale === "es-MX" ? "English" : "Español (México)"}
    </Button>
    <h1 className="text-3xl font-semibold tracking-tight">{copy.claimTitle}</h1>
    <p className="text-sm text-muted-foreground">{copy.claimHelp}</p>
    {state === "loading" && <p role="status">{copy.claimLoading}</p>}
    {message && <p role={state === "error" ? "alert" : "status"} className="text-sm">{copy[message]}</p>}
    {state !== "loading" && (token || agreementId) && <Button type="button" disabled={state === "busy"} onClick={() => void open()}>
      {state === "busy" ? copy.claimBusy : state === "mail" ? copy.claimRetry : copy.claimContinue}
    </Button>}
    <p><Link className="text-sm underline" href={participantAgreementPath(locale)}>{copy.claimList}</Link></p>
  </div>;
}
