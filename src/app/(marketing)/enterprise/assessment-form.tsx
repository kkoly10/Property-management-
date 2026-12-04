"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  assessmentNeeds, assessmentPropertyRanges, assessmentReceipt, assessmentRegions, assessmentSubmission,
  assessmentSystems, assessmentUnitRanges,
} from "@/lib/validation/enterprise-assessment";

type Receipt = { reference: string; receivedAt: string };

function Choice({ name, label, options }: { name: string; label: string; options: Record<string, string> }) {
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      {label}
      <select required name={name} defaultValue=""
        className="min-h-11 w-full rounded-md border bg-background px-3 text-base">
        <option value="" disabled>Select an option</option>
        {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  );
}

function Checkboxes({
  name, label, options,
}: { name: string; label: string; options: Record<string, string> }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      <div className="grid gap-1 sm:grid-cols-2">
        {Object.entries(options).map(([value, text]) => (
          <label key={value} className="flex min-h-10 items-center gap-3 rounded-md border px-3 py-1.5 text-sm">
            <input type="checkbox" name={name} value={value} className="size-4 shrink-0 accent-primary" />{text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function AssessmentForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const operation = useRef<{ key: string; payload: string } | null>(null);
  const inFlight = useRef(false);
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error || receipt) feedback.current?.focus(); }, [error, receipt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const form = new FormData(event.currentTarget);
    const input = assessmentSubmission.safeParse({
      companyName: form.get("companyName"),
      contactName: form.get("contactName"),
      contactEmail: form.get("contactEmail"),
      regions: form.getAll("regions"),
      unitRange: form.get("unitRange"),
      propertyRange: form.get("propertyRange"),
      currentSystem: form.get("currentSystem"),
      needs: form.getAll("needs"),
    });
    if (!input.success) {
      setError(input.error.issues.some((issue) => issue.path[0] === "regions")
        ? "Select at least one operating region."
        : "Enter a valid work email and complete the company and portfolio details.");
      return;
    }

    const payload = JSON.stringify(input.data);
    if (operation.current?.payload !== payload) operation.current = { key: crypto.randomUUID(), payload };
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/enterprise-assessments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": operation.current.key },
        body: payload,
      });
      const data = await response.json();
      const saved = assessmentReceipt.safeParse(data);
      if (response.ok && saved.success) {
        setReceipt(saved.data);
        operation.current = null;
        return;
      }
      if (response.status === 409) operation.current = null;
      setError(typeof data?.error === "string" ? data.error : "We couldn’t confirm receipt. Try again with the same details.");
    } catch {
      setError("We couldn’t confirm receipt. Try again with the same details.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (receipt) {
    return (
      <div ref={feedback} tabIndex={-1} role="status" className="space-y-3 rounded-xl border bg-card p-5 sm:p-7">
        <h2 className="text-2xl font-semibold">Assessment received</h2>
        <p className="text-sm leading-6 text-muted-foreground">Keep this reference for correspondence about your request.</p>
        <p className="break-all rounded-md bg-muted p-3 font-mono text-sm">{receipt.reference}</p>
        <Link className="text-sm font-medium text-primary underline underline-offset-4" href="/login?next=%2Fsettings%2Fassisted-implementation">
          Open implementation settings after your handoff
        </Link>
      </div>
    );
  }

  return (
    <form method="post" action="/api/v1/enterprise-assessments" onSubmit={submit} className="space-y-5 rounded-xl border bg-card p-5 sm:p-7">
      <fieldset disabled={busy} className="space-y-5">
        <legend className="mb-4 text-lg font-semibold">Business contact</legend>
        <label className="grid gap-1.5 text-sm font-medium">
          Company name
          <Input name="companyName" autoComplete="organization" minLength={2} maxLength={120} required />
        </label>
        <div className="grid gap-5 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm font-medium">
            Contact name
            <Input name="contactName" autoComplete="name" minLength={2} maxLength={100} required />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Work email
            <Input name="contactEmail" type="email" autoComplete="email" maxLength={254} required />
          </label>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Choice name="unitRange" label="Active units" options={assessmentUnitRanges} />
          <Choice name="propertyRange" label="Properties" options={assessmentPropertyRanges} />
        </div>
        <Checkboxes name="regions" label="Operating regions" options={assessmentRegions} />
        <Choice name="currentSystem" label="Current system" options={assessmentSystems} />
        <Checkboxes name="needs" label="What would you like to review? (optional)" options={assessmentNeeds} />
      </fieldset>
      {error ? <div ref={feedback} tabIndex={-1} role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">{error}</div> : null}
      <Button size="lg" type="submit" disabled={busy} className="w-full sm:w-auto">
        {busy ? "Submitting…" : "Request assessment"}
      </Button>
    </form>
  );
}
