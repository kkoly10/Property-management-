"use client";

import { useRef, useState } from "react";
import { CheckCircle2, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { OwnerApprovalLimit } from "@/lib/data/owner-approval-limit";
import { formatMinor } from "@/lib/tenancies/charge-money";
import { OWNER_APPROVAL_LIMIT_COPY, type OwnerApprovalLimitLocale } from "./owner-approval-limit-copy";

/** "500", "1,250.50" or "" (no limit). Zero is allowed: every repair with an estimate goes to the owner. */
export function parseLimit(value: string): { ok: true; minor: number | null } | { ok: false } {
  const cleaned = value.replace(/[,\s$]/g, "");
  if (!cleaned) return { ok: true, minor: null };
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return { ok: false };
  return { ok: true, minor: Math.round(Number(cleaned) * 100) };
}

export function OwnerApprovalLimitForm({ limit, locale, disabled }: { limit: OwnerApprovalLimit; locale: OwnerApprovalLimitLocale; disabled: boolean }) {
  const copy = OWNER_APPROVAL_LIMIT_COPY[locale];
  const [value, setValue] = useState(limit.thresholdMinor === null ? "" : (limit.thresholdMinor / 100).toFixed(2));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // What the workspace holds now. Kept here rather than re-read, so "Saved." stays on screen and the
  // next change is sent against the version this save produced.
  const [stored, setStored] = useState({ thresholdMinor: limit.thresholdMinor, version: limit.version });
  const key = useRef<string | null>(null);
  const parsed = parseLimit(value);
  const unchanged = parsed.ok && parsed.minor === stored.thresholdMinor;

  async function save() {
    if (!parsed.ok) { setError(copy.invalid); return; }
    setPending(true); setError(null); setSaved(false);
    key.current ??= crypto.randomUUID();
    try {
      const response = await fetch("/api/v1/settings/owner-approval-limit", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": key.current },
        body: JSON.stringify({ organizationId: limit.organizationId, thresholdMinor: parsed.minor, expectedVersion: stored.version }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string; thresholdMinor?: number | null; version?: number };
      if (!response.ok || typeof body.version !== "number") { key.current = null; throw new Error(body.error ?? copy.failed); }
      key.current = null;
      setStored({ thresholdMinor: body.thresholdMinor ?? null, version: body.version });
      setSaved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.failed);
    } finally {
      setPending(false);
    }
  }

  return <div className="space-y-4">
    {error ? <Alert variant="destructive"><AlertTitle>{copy.notSaved}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
    <div className="space-y-2">
      <Label htmlFor="owner-approval-limit">{copy.label(limit.currencyCode)}</Label>
      <Input id="owner-approval-limit" inputMode="decimal" placeholder={copy.placeholder} value={value} disabled={disabled || pending || !limit.canManage}
        onChange={(event) => { setValue(event.target.value); setSaved(false); key.current = null; }} className="max-w-xs" />
      <p className="text-sm text-muted-foreground">
        {parsed.ok && parsed.minor !== null ? copy.preview(formatMinor(parsed.minor, limit.currencyCode)) : parsed.ok ? copy.noLimit : copy.invalid}
      </p>
    </div>
    {limit.canManage ? <Button type="button" disabled={disabled || pending || !parsed.ok || unchanged} onClick={save}>
      {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}{copy.save}
    </Button> : <p className="text-sm text-muted-foreground">{copy.readOnly}</p>}
    {saved ? <p role="status" className="flex items-center gap-1.5 text-sm text-success"><CheckCircle2 className="h-4 w-4" />{copy.saved}</p> : null}
  </div>;
}
