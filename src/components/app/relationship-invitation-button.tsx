"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, Mail, Send } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { EditResidentContact } from "@/components/app/record-edits/edit-resident-contact";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { INVITATION_DELIVERY_COPY } from "@/lib/notifications/delivery-copy";
import type { InvitationDeliveryState } from "@/lib/data/invitation-delivery";

export type RelationshipInvitationButtonProps = {
  relationshipId: string;
  relationshipType: "resident_person" | "owner_entity";
  organizationId: string;
  email: string | null;
  invitationState: "active" | "invited" | "not_invited";
  /** Whether the pending invitation's email left. Null when there is no pending invitation. */
  invitationDelivery: InvitationDeliveryState | null;
  disabled: boolean;
};

export function RelationshipInvitationButton({ relationshipId, relationshipType, organizationId, email, invitationState,
  invitationDelivery, disabled }: RelationshipInvitationButtonProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [alreadyActive, setAlreadyActive] = useState(false);
  const [locale, setLocale] = useState<AuthEntryLocale>("en-US");
  const [retrying, setRetrying] = useState(false);
  const submission = useRef<{ key: string; body: string } | null>(null);
  const localeId = useId();
  const owner = relationshipType === "owner_entity";
  const redirectSurface = owner ? "crecy_owner" : "crecy_living";
  const action = owner
    ? { invite: "Invite owner to portal", resend: "Resend owner invite" }
    : { invite: "Invite to portal", resend: "Resend invite" };

  if (invitationState === "active" || alreadyActive) return <Badge variant="info">Portal active</Badge>;

  async function invite() {
    if (disabled || pending || !email) return;
    setPending(true);
    setError(null);
    submission.current ??= {
      key: crypto.randomUUID(),
      body: JSON.stringify({ organizationId, relationshipType, relationshipId, email, locale, redirectSurface }),
    };
    const { key, body: requestBody } = submission.current;
    try {
      const response = await fetch("/api/v1/invitations", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: requestBody,
      });
      const body = await response.json() as { error?: string; code?: string };
      if (!response.ok) {
        // Some managers can invite without access to the relationship table. The command can still report active access.
        if (body.code === "RELATIONSHIP_ALREADY_ACTIVE") { setAlreadyActive(true); router.refresh(); return; }
        submission.current = null;
        throw new Error(body.error ?? "The invitation could not be created.");
      }
      setSent(true);
      router.refresh();
    } catch (caught) {
      setRetrying(submission.current !== null);
      setError(caught instanceof Error ? caught.message : "The invitation could not be created.");
    } finally {
      setPending(false);
    }
  }

  // Queued, not sent: the route records the invitation and queues its email for the notification
  // worker, which is the only thing that can report an actual delivery.
  if (sent) return <Badge variant="success"><CheckCircle2 className="h-3.5 w-3.5" />Invitation queued</Badge>;

  // After a refresh the operator needs the state the WORKER reached, not the optimistic one this
  // component set. "Invited" only says a record exists; an invitation whose email dead-lettered will
  // never be accepted and otherwise looks identical to one sitting unread in an inbox.
  const delivery = invitationState === "invited" && invitationDelivery
    ? INVITATION_DELIVERY_COPY[invitationDelivery]
    : null;

  return <div className="flex flex-col items-end gap-1">
    {delivery && <Badge variant={delivery.variant} title={delivery.hint}>{delivery.label}</Badge>}
    {email ? <div className="space-y-1">
      <Label htmlFor={localeId}>Invitation language</Label>
      <NativeSelect id={localeId} value={locale} disabled={disabled || pending || retrying}
        onChange={(event) => setLocale(authEntryLocale(event.currentTarget.value))}>
        <option value="en-US">English (United States)</option>
        <option value="es-MX" lang="es-MX">Español (México)</option>
      </NativeSelect>
    </div> : null}
    <Button type="button" size="sm" variant={invitationState === "invited" ? "outline" : "default"} disabled={disabled || pending || !email} onClick={invite}>
      {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : invitationState === "invited" ? <Mail className="h-4 w-4" /> : <Send className="h-4 w-4" />}
      {invitationState === "invited" ? action.resend : action.invite}
    </Button>
    {/* No email means no invitation can be sent: open the resident's contact editor right here. Owner
        emails live on the owner record, which this button cannot edit. */}
    {!email ? owner ? <span className="text-xs text-muted-foreground">Add an email to the owner record to invite</span>
      : <EditResidentContact organizationId={organizationId} personId={relationshipId} disabled={disabled} label="Add an email to invite" emphasis="ghost" /> : null}
    {error ? <span role="alert" className="max-w-[220px] text-right text-xs text-destructive">
      {error}{retrying ? " Retry to confirm the same invitation and language." : null}
    </span> : null}
  </div>;
}
