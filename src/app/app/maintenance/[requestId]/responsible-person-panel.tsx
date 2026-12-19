"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle } from "lucide-react";
import { z } from "zod";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { StaffAvatar } from "@/components/staff/staff-avatar";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { MaintenanceAssignee } from "@/lib/data/maintenance";
import { maintenanceAssignmentReceiptSchema, type MaintenanceAssignees } from "@/lib/validation/maintenance-assignment";

const ROLE_LABELS: Record<string, string> = {
  org_owner: "Owner", org_admin: "Administrator", property_manager: "Property manager",
  maintenance_coordinator: "Maintenance coordinator",
  maintenance_technician: "Maintenance technician",
};
const rejection = z.object({ error: z.string().min(1) });

/**
 * The one person on the team who owns this request. New requests are given to the maintenance
 * coordinator scoped to the property (then the property manager, then an administrator, then the
 * owner); that person is emailed, and so is anyone it is handed to.
 */
export function ResponsiblePersonPanel({ organizationId, requestId, assignee, assignees, disabled, membersWithPhoto = [] }: {
  organizationId: string; requestId: string; assignee: MaintenanceAssignee | null | undefined;
  assignees: MaintenanceAssignees | null; disabled: boolean; membersWithPhoto?: string[];
}) {
  const router = useRouter();
  const current = assignee && assignee.active ? assignee : null;
  const [selected, setSelected] = useState(current?.membershipId ?? assignees?.items[0]?.membershipId ?? "");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "done"; text: string } | null>(null);
  const key = useRef<string | null>(null);

  const options = assignees?.items ?? [];
  // With nobody responsible yet, a single eligible person (often the owner of a one-person workspace) can still
  // be made responsible; once someone is, a change needs a second person to hand it to.
  const canChange = Boolean(assignees?.canAssign) && !disabled && (options.length > 1 || (!current && options.length === 1));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!assignees || !selected || pending) return;
    setPending(true);
    setMessage(null);
    key.current ??= crypto.randomUUID();
    try {
      const response = await fetch(`/api/v1/maintenance-requests/${requestId}/assignment`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key.current },
        body: JSON.stringify({ organizationId, assigneeMembershipId: selected, expectedVersion: assignees.version }),
      });
      const body: unknown = await response.json().catch(() => null);
      const receipt = maintenanceAssignmentReceiptSchema.safeParse(body);
      if (response.ok && receipt.success) {
        key.current = null;
        const name = options.find((option) => option.membershipId === selected);
        setMessage({ kind: "done", text: receipt.data.changed
          ? `${name?.isMe ? "You are" : `${name?.displayName ?? "They"} is`} now responsible${name?.isMe ? "" : " and has been emailed"}.`
          : "No change: they were already responsible." });
        router.refresh();
        return;
      }
      key.current = null;
      const parsed = rejection.safeParse(body);
      setMessage({ kind: "error", text: parsed.success ? parsed.data.error : "The request could not be reassigned. Try again." });
    } catch {
      setMessage({ kind: "error", text: "The connection dropped. Refresh to see whether the change was saved." });
    } finally {
      setPending(false);
    }
  }

  return (
    <WorkspacePanel title="Responsible person" description="Who on your team owns this request until it is resolved.">
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <StaffAvatar membershipId={current?.membershipId ?? ""} name={current?.displayName ?? null}
            alt={current ? current.displayName : "No one responsible yet"} size="md"
            hasPhoto={Boolean(current && membersWithPhoto.includes(current.membershipId))}
            className={current ? undefined : "bg-muted text-muted-foreground"} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">
              {current ? (current.isMe ? `${current.displayName} (you)` : current.displayName) : "No one yet"}
            </p>
            <p className="text-xs text-muted-foreground">
              {current ? ROLE_LABELS[current.roleCode] ?? "Team member"
                : canChange ? "Choose who owns this request. The resident sees their name and photo."
                : options.length > 0 ? "Nobody owns this request."
                : "Nobody on your team can manage maintenance at this property. Invite a maintenance coordinator or property manager and give them this property."}
            </p>
          </div>
        </div>

        {canChange ? (
          <form className="space-y-3" onSubmit={submit}>
            <div className="space-y-1.5">
              <Label htmlFor={`responsible-${requestId}`}>Hand this request to</Label>
              <NativeSelect id={`responsible-${requestId}`} value={selected} disabled={pending}
                onChange={(event) => { setSelected(event.target.value); key.current = null; setMessage(null); }}>
                {options.map((option) => (
                  <option key={option.membershipId} value={option.membershipId}>
                    {option.isMe ? `${option.displayName} (you)` : option.displayName} · {ROLE_LABELS[option.roleCode] ?? "Team member"}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <Button type="submit" variant="outline" className="w-full" disabled={pending || selected === current?.membershipId}>
              {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
              {pending ? "Saving…" : "Make responsible"}
            </Button>
          </form>
        ) : null}

        {message ? (
          <Alert variant={message.kind === "error" ? "destructive" : "default"} role="status">
            {message.kind === "done" ? <CheckCircle2 aria-hidden="true" className="h-4 w-4" /> : null}
            <AlertDescription>{message.text}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </WorkspacePanel>
  );
}
