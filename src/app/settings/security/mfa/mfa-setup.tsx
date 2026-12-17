"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, KeyRound, LoaderCircle, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { createClient } from "@/lib/supabase/client";
import { mfaCopy } from "../security-copy";

type Mode = "loading" | "intro" | "enrolling" | "scan" | "challenge" | "verifying" | "complete";

export function MfaSetup({ returnTo, requireChallenge = false, locale = "en-US" }: {
  returnTo: string; requireChallenge?: boolean; locale?: AuthEntryLocale;
}) {
  const copy = mfaCopy[locale];
  const [mode, setMode] = useState<Mode>("loading");
  const [factorId, setFactorId] = useState("");
  const [qrCode, setQrCode] = useState("");
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const initialized = useRef(false);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    void (async () => {
      const supabase = createClient();
      const [assurance, factors] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
      ]);
      if (assurance.error || factors.error) {
        const detail = assurance.error?.message ?? factors.error?.message;
        setError(locale === "en-US" && detail ? detail : copy.loadFailure);
        setMode("intro");
        return;
      }
      if (assurance.data.currentLevel === "aal2" && !requireChallenge) {
        setMode("complete");
        return;
      }
      const verifiedTotp = factors.data.totp.find((factor: { id: string; status: string }) => factor.status === "verified");
      if (verifiedTotp) {
        setFactorId(verifiedTotp.id);
        setMode("challenge");
      } else {
        setMode("intro");
      }
    })().catch(() => {
      setError(copy.loadFailure);
      setMode("intro");
    });
  }, [copy.loadFailure, locale, requireChallenge]);

  async function beginEnrollment() {
    setError(null);
    setMode("enrolling");
    try {
      const { data, error } = await createClient().auth.mfa.enroll({ factorType: "totp", friendlyName: "Crecy operator" });
      if (error) {
        setError(locale === "en-US" ? error.message : copy.enrollmentFailure);
        setMode("intro");
        return;
      }
      setFactorId(data.id);
      setQrCode(data.totp.qr_code);
      setSecret(data.totp.secret);
      setMode("scan");
    } catch {
      setError(copy.enrollmentFailure);
      setMode("intro");
    }
  }

  async function verify() {
    if (!/^\d{6}$/.test(code)) {
      setError(copy.invalidCode);
      return;
    }
    setError(null);
    setMode("verifying");
    try {
      const { error } = await createClient().auth.mfa.challengeAndVerify({ factorId, code });
      if (error) {
        setError(locale === "en-US" ? error.message : copy.verificationFailure);
        setMode(qrCode ? "scan" : "challenge");
        return;
      }
      setMode("complete");
    } catch {
      setError(copy.verificationFailure);
      setMode(qrCode ? "scan" : "challenge");
    }
  }

  if (mode === "loading") return <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />{copy.checking}</div>;
  if (mode === "complete") return <div className="space-y-5 text-center"><CheckCircle2 aria-hidden="true" className="mx-auto h-12 w-12 text-success" /><div><h2 className="text-xl font-semibold">{copy.verified}</h2><p className="mt-2 text-sm text-muted-foreground">{copy.verifiedDetail}</p></div><Button onClick={() => window.location.assign(returnTo)}>{copy.continue}</Button></div>;

  return (
    <div className="space-y-5">
      {mode === "intro" ? <div className="space-y-5 text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary text-secondary-foreground"><ShieldCheck aria-hidden="true" className="h-7 w-7" /></span>
        <div><h2 className="text-xl font-semibold">{copy.add}</h2><p className="mt-2 text-sm leading-6 text-muted-foreground">{copy.addDetail}</p></div>
        <Button onClick={beginEnrollment}>{copy.setup}</Button>
      </div> : null}
      {mode === "enrolling" ? <div role="status" className="flex items-center justify-center gap-2 text-sm text-muted-foreground"><LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />{copy.preparing}</div> : null}
      {mode === "scan" ? <div className="space-y-5">
        <div className="text-center"><h2 className="text-xl font-semibold">{copy.scan}</h2><p className="mt-2 text-sm text-muted-foreground">{copy.scanDetail}</p></div>
        <div className="mx-auto w-fit rounded-xl border bg-white p-3"><Image src={qrCode} alt={copy.qrCode} width={220} height={220} unoptimized /></div>
        <div className="rounded-lg bg-muted p-3 text-center"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{copy.manualCode}</p><p className="mt-1 break-all font-mono text-sm">{secret}</p></div>
      </div> : null}
      {mode === "challenge" ? <div className="text-center"><KeyRound aria-hidden="true" className="mx-auto h-10 w-10 text-primary" /><h2 className="mt-4 text-xl font-semibold">{copy.challenge}</h2><p className="mt-2 text-sm text-muted-foreground">{copy.challengeDetail}</p></div> : null}
      {mode === "scan" || mode === "challenge" || mode === "verifying" ? <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
        <div><Label htmlFor="totp-code">{copy.code}</Label><Input id="totp-code" className="mt-2 text-center font-mono text-lg tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={mode === "verifying"} /></div>
        <Button className="w-full" type="submit" disabled={mode === "verifying" || code.length !== 6}>
          {mode === "verifying" ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <ShieldCheck aria-hidden="true" className="h-4 w-4" />}
          {mode === "verifying" ? copy.verifying : copy.verify}
        </Button>
      </form> : null}
      {error ? <Alert variant="destructive"><AlertTitle>{copy.error}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
    </div>
  );
}
