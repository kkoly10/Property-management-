"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, Send, X } from "lucide-react";
import type { DeliveryRecipient } from "@/lib/data/documents";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { getScopedDocumentDeliveryRecipients } from "./delivery-recipient-action";

type Channel = "portal" | "email";
const keyForRecipient = (recipient: DeliveryRecipient) => `${recipient.relationshipType}:${recipient.relationshipId}`;

/**
 * Sends a clean document to an active portal recipient. The operator can explicitly request a signature.
 */
export function DocumentDeliverForm({
  organizationId,
  documentId,
  documentVersionId,
  documentTitle,
  recipients,
  disabled,
}: {
  organizationId: string;
  documentId?: string;
  documentVersionId: string;
  documentTitle: string;
  recipients: DeliveryRecipient[];
  disabled: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [recipientKey, setRecipientKey] = useState("");
  const [channel, setChannel] = useState<Channel>("portal");
  const [signatureRequested, setSignatureRequested] = useState(false);
  const [pending, setPending] = useState(false);
  const [scopedRecipients, setScopedRecipients] = useState<DeliveryRecipient[]>([]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [recipientLookupFailed, setRecipientLookupFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ id: string; message: string } | null>(null);
  const idempotencyKey = useRef<string | null>(null);

  const choices = useMemo(() => {
    const existing = new Map(recipients.map((recipient) => [keyForRecipient(recipient), recipient]));
    for (const recipient of scopedRecipients) existing.set(keyForRecipient(recipient), recipient);
    return [...existing.values()].sort((left, right) => left.label.localeCompare(right.label));
  }, [recipients, scopedRecipients]);
  const residents = choices.filter((recipient) => recipient.kind === "Resident");
  const owners = choices.filter((recipient) => recipient.kind === "Owner");
  const selected = choices.find((recipient) => keyForRecipient(recipient) === recipientKey);
  const emailUnavailable = channel === "email" && selected?.hasEmail === false;

  function reset() { idempotencyKey.current = null; setError(null); }
  async function openForm() {
    setOpen(true);
    setRecipientKey("");
    setScopedRecipients([]);
    setRecipientLookupFailed(false);
    if (disabled) return;
    setLoadingRecipients(true);
    try {
      const result = await getScopedDocumentDeliveryRecipients(documentVersionId);
      if (result) setScopedRecipients(result);
      else setRecipientLookupFailed(true);
    } catch {
      setRecipientLookupFailed(true);
    } finally {
      setLoadingRecipients(false);
    }
  }

  if (receipt) {
    return <div className="space-y-1 text-sm">
      <p className="flex items-center gap-2 text-success"><CheckCircle2 className="h-4 w-4" />{receipt.message}</p>
      {documentId ? <Link href={{ pathname: `/app/documents/${documentId}/deliveries`, query: { delivery: receipt.id } }}
        className="ml-6 font-medium text-primary hover:underline">View delivery status</Link> : null}
    </div>;
  }

  if (!open) {
    return <Button variant="outline" size="sm" onClick={openForm}>
      <Send className="h-4 w-4" />Deliver
    </Button>;
  }

  async function deliver() {
    if (!selected) { setError("Choose who should receive this document."); return; }
    if (emailUnavailable) { setError("This recipient has no email on file. Deliver to their portal instead."); return; }
    setPending(true);
    setError(null);
    idempotencyKey.current ??= crypto.randomUUID();
    try {
      const response = await fetch("/api/v1/document-deliveries", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey.current },
        body: JSON.stringify({
          organizationId,
          documentVersionId,
          recipientRelationshipType: selected.relationshipType,
          recipientRelationshipId: selected.relationshipId,
          deliveryChannel: channel,
          signatureRequested,
        }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string; documentDeliveryId?: string; status?: string };
      if (!response.ok) {
        if (response.status < 500 && response.status !== 409) idempotencyKey.current = null;
        throw new Error(body.error ?? "The document could not be delivered.");
      }
      if (!body.documentDeliveryId || !body.status) throw new Error("Retry to confirm the delivery result.");
      const message = channel === "portal" && body.status === "delivered"
        ? `Delivered to ${selected.label}`
        : channel === "email" && body.status === "queued"
          ? `Email queued for ${selected.label}`
          : channel === "email" && body.status === "sent"
            ? `Email accepted by the provider for ${selected.label}`
            : null;
      if (!message) throw new Error("Retry to confirm the delivery result.");
      setReceipt({ id: body.documentDeliveryId, message });
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The document could not be delivered.");
    } finally {
      setPending(false);
    }
  }

  return <div className="w-full space-y-3 rounded-lg border bg-muted/30 p-3 sm:w-80">
    <div className="flex items-center justify-between">
      <p className="text-sm font-semibold">Deliver document</p>
      <button type="button" aria-label="Close" disabled={loadingRecipients} className="text-muted-foreground hover:text-foreground" onClick={() => { setOpen(false); reset(); }}><X className="h-4 w-4" /></button>
    </div>
    <p className="truncate text-xs text-muted-foreground">{documentTitle}</p>
    <div className="space-y-1.5">
      <Label htmlFor={`recipient-${documentVersionId}`}>Recipient</Label>
      <NativeSelect id={`recipient-${documentVersionId}`} value={recipientKey} disabled={pending || loadingRecipients} onChange={(event) => { setRecipientKey(event.target.value); reset(); }}>
        <option value="" disabled>Select a recipient…</option>
        {residents.length ? <optgroup label="Residents">{residents.map((recipient) => <option key={`${recipient.relationshipType}:${recipient.relationshipId}`} value={`${recipient.relationshipType}:${recipient.relationshipId}`}>{recipient.label}</option>)}</optgroup> : null}
        {owners.length ? <optgroup label="Owners">{owners.map((recipient) => <option key={`${recipient.relationshipType}:${recipient.relationshipId}`} value={`${recipient.relationshipType}:${recipient.relationshipId}`}>{recipient.label}</option>)}</optgroup> : null}
      </NativeSelect>
      {loadingRecipients ? <p role="status" className="text-xs text-muted-foreground">Loading recipients…</p> : null}
      {recipientLookupFailed ? <p role="alert" className="text-xs text-warning">Additional recipients could not be loaded. Reopen the form to try again.</p> : null}
      {!loadingRecipients && !recipientLookupFailed && choices.length === 0 ? <p className="text-xs text-muted-foreground">No recipients are available for this document.</p> : null}
    </div>
    <div className="space-y-1.5">
      <Label htmlFor={`channel-${documentVersionId}`}>How to send</Label>
      <NativeSelect id={`channel-${documentVersionId}`} value={channel} disabled={pending} onChange={(event) => { setChannel(event.target.value as Channel); reset(); }}>
        <option value="portal">In their portal</option>
        <option value="email">Email a secure notification</option>
      </NativeSelect>
      {emailUnavailable ? <p className="text-xs text-warning">This recipient has no email on file. Use their portal instead.</p> : null}
    </div>
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" checked={signatureRequested} disabled={pending || disabled} onChange={(event) => { setSignatureRequested(event.target.checked); reset(); }} className="mt-0.5 h-4 w-4 shrink-0 accent-primary" />
      <span>Request electronic signature</span>
    </label>
    {disabled ? <p className="text-xs text-muted-foreground">Delivery becomes available once this workspace is connected.</p> : null}
    {error ? <Alert variant="destructive"><AlertTitle>Not delivered</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
    <div className="flex items-center gap-2">
      <Button size="sm" disabled={disabled || pending || loadingRecipients || !selected || emailUnavailable} onClick={deliver}>
        {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}Send
      </Button>
      <Button size="sm" variant="ghost" disabled={pending || loadingRecipients} onClick={() => { setOpen(false); reset(); }}>Cancel</Button>
    </div>
  </div>;
}
