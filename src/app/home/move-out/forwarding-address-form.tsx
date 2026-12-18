"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { forwardingAddressReceiptSchema } from "@/lib/validation/move-out";
import { moveOutCopy } from "./move-out-copy";

/** A resident tells their property team where to mail the deposit refund and final statement. */
export function ForwardingAddressForm({ tenancyId, hasAddress, locale, disabled }: {
  tenancyId: string; hasAddress: boolean; locale: AuthEntryLocale; disabled: boolean;
}) {
  const copy = moveOutCopy[locale];
  const router = useRouter();
  const key = useRef<string | null>(null);
  const [address, setAddress] = useState("");
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<{ error: boolean; text: string } | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending || disabled) return;
    if (address.trim().length < 10) { setOutcome({ error: true, text: copy.tooShort }); return; }
    setPending(true);
    setOutcome(null);
    key.current ??= crypto.randomUUID();
    try {
      const response = await fetch(`/api/v1/tenancies/${tenancyId}/forwarding-address`, {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": key.current }, body: JSON.stringify({ address }),
      });
      const receipt = forwardingAddressReceiptSchema.safeParse(await response.json().catch(() => null));
      key.current = null;
      if (!response.ok || !receipt.success) { setOutcome({ error: true, text: copy.failed }); return; }
      setOutcome({ error: false, text: receipt.data.changed ? copy.savedNow : copy.sameAddress });
      setAddress("");
      router.refresh();
    } catch {
      setOutcome({ error: true, text: copy.failed });
    } finally {
      setPending(false);
    }
  }

  const id = `forwarding-address-${tenancyId}`;
  return <form className="space-y-2" onSubmit={submit}>
    <Label htmlFor={id}>{hasAddress ? copy.replaceLabel : copy.addressLabel}</Label>
    <Textarea id={id} rows={3} maxLength={500} value={address} disabled={disabled || pending} autoComplete="street-address"
      onChange={(event) => { setAddress(event.target.value); setOutcome(null); key.current = null; }} />
    <Button type="submit" size="sm" disabled={disabled || pending}>
      {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      {pending ? copy.saving : copy.save}
    </Button>
    {outcome ? <Alert variant={outcome.error ? "destructive" : "default"} role="status"><AlertDescription>{outcome.text}</AlertDescription></Alert> : null}
  </form>;
}
